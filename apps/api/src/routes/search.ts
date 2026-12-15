import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { searchFares, type SupplierConfig, type PlatformCredentials, type SupplierDiagnostic } from "@zamrabooking/suppliers";
import type { Env, Variables } from "../types.js";
import { logSupplierCall } from "../lib/supplier-logger.js";
import { DISPLAY_CURRENCIES, getFx, type ForeignCurrency } from "../lib/fx.js";
import { agentNumberFrom, resolveAgentNumber, trackAgentActivity, type ResolvedAgent } from "../lib/agent-number.js";
import { collectExchanges, persistExchanges, persistInBackground } from "../lib/api-exchanges.js";
import { recordFareObservation, sendFareAlerts } from "../lib/fare-insights.js";
import { recordFareHistory } from "../lib/fare-history.js";
import { isAkbarSpecial, recordAkbarSpecialFares } from "../lib/akbar-special-sheet.js";
import { optionalAgentId } from "../lib/agent-markup.js";
import { agentPricing, rulesFor } from "../lib/agent-program.js";
import { akbarClient, getAkbarSettings, getAkbarToken, getPoomasSettings, rememberOfflineFares, searchManualFares } from "../lib/flight-sources.js";

const searchSchema = z.object({
  origin:        z.string().length(3).toUpperCase(),
  destination:   z.string().length(3).toUpperCase(),
  departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  returnDate:    z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  adults:        z.number().int().min(1).max(9).default(1),
  children:      z.number().int().min(0).max(9).default(0),
  infants:       z.number().int().min(0).max(4).default(0),
  cabinClass:    z.enum(["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"]).default("ECONOMY"),
  tripType:      z.enum(["ONEWAY", "ROUNDTRIP", "MULTICITY"]).default("ONEWAY"),
  currency:      z.enum(DISPLAY_CURRENCIES).optional(),
  // Leadvyne Live Agency: the agency's ZamraBooking agent number (or header X-FP-Agent).
  agentNumber:   z.string().max(20).optional(),
  // Multi-city legs (2–6); round trips can use returnDate instead.
  legs: z.array(z.object({
    origin:        z.string().length(3).toUpperCase(),
    destination:   z.string().length(3).toUpperCase(),
    departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).min(2).max(6).optional(),
  // TripJack passenger fare type (Student / Senior Citizen fares).
  fareType:      z.enum(["REGULAR", "STUDENT", "SENIOR_CITIZEN"]).default("REGULAR"),
}).superRefine((p, ctx) => {
  if (p.tripType === "ROUNDTRIP" && !p.returnDate && !p.legs) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["returnDate"], message: "returnDate is required for a round trip" });
  if (p.tripType === "MULTICITY" && !p.legs) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["legs"], message: "legs are required for multi-city" });
  if (p.infants > p.adults) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["infants"], message: "Infants cannot exceed adults" });
  // 9 seats max; lap infants don't take a seat (limited to one per adult above).
  if (p.adults + p.children > 9) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["adults"], message: "Adults and children cannot exceed 9" });
});

const SERP_TRIAL_TTL = 60 * 60 * 24;

interface TripjackAdminConfig {
  enabled?: boolean;
  apiKey?: string;
  baseUrl?: string;
}

async function tripjackAdminConfig(env: Env, tenantId: string): Promise<TripjackAdminConfig | null> {
  try {
    return await env.TENANT_CACHE_KV.get(
      `admin_settings:${tenantId}:integration:tripjack`,
      "json",
    ) as TripjackAdminConfig | null;
  } catch (err) {
    console.error("[search] TripJack admin configuration unavailable; using existing credentials", err);
    return null;
  }
}

function platformCredentialsFromEnv(env: Env): PlatformCredentials {
  return {
    // RIYA, DUFFEL and GOOGLE_SERP are temporarily disabled — credentials intentionally excluded
    ...((env.TRIPJACK_API_KEY || env.TRIPJACK_PROXY_KEY) && env.TRIPJACK_API_BASE_URL
      ? { TRIPJACK: { apiKey: env.TRIPJACK_API_KEY, baseUrl: env.TRIPJACK_API_BASE_URL, proxyKey: env.TRIPJACK_PROXY_KEY } }
      : {}),
  };
}

const TRIPJACK_SEARCH_TIMEOUT_MS = 28_000;

const TEMPORARILY_DISABLED_SUPPLIERS = new Set<string>(["RIYA", "DUFFEL", "GOOGLE_SERP"]);

function supplierConfigsForTenant(tenant: Variables["tenant"], platformCredentials: PlatformCredentials): SupplierConfig[] {
  const supplierConfigs: SupplierConfig[] = tenant.supplierConfigs
    .filter((sc) => !TEMPORARILY_DISABLED_SUPPLIERS.has(sc.supplier))
    .map((sc) => ({
      name:        sc.supplier as "RIYA" | "TRIPJACK" | "GOOGLE_SERP" | "DUFFEL",
      isEnabled:   sc.isEnabled,
      priority:    sc.priority,
      credentials: sc.credentials,
      timeoutMs:   sc.timeoutMs,
      maxRetries:  sc.maxRetries,
    }));

  const configuredNames = new Set(supplierConfigs.map((s) => s.name));
  const defaults: Array<{ name: SupplierConfig["name"]; priority: number; timeoutMs: number }> = [
    { name: "TRIPJACK", priority: 20, timeoutMs: 15000 },
    // RIYA, DUFFEL and GOOGLE_SERP temporarily disabled
  ];

  for (const def of defaults) {
    if (!configuredNames.has(def.name) && platformCredentials[def.name]) {
      supplierConfigs.push({
        name: def.name,
        isEnabled: true,
        priority: def.priority,
        credentials: null,
        timeoutMs: def.timeoutMs,
        maxRetries: 0,
      });
    }
  }

  // Suppress connection errors for suppliers enabled in the DB but with no credentials
  // available — neither a platform secret nor tenant-DB credentials. Prevents noise from
  // suppliers that are enabled in the tenant row but not actually deployed.
  for (const config of supplierConfigs) {
    if (config.isEnabled && !platformCredentials[config.name] && !config.credentials) {
      config.isEnabled = false;
    }
  }

  return supplierConfigs;
}

export async function resolveFlightSuppliers(env: Env, tenant: Variables["tenant"], tenantId: string) {
  const platformCredentials = platformCredentialsFromEnv(env);
  const savedTripjack = await tripjackAdminConfig(env, tenantId);
  const tripjackApiKey = savedTripjack?.apiKey || env.TRIPJACK_API_KEY;
  const tripjackBaseUrl = env.TRIPJACK_API_BASE_URL || savedTripjack?.baseUrl;
  if ((tripjackApiKey || env.TRIPJACK_PROXY_KEY) && tripjackBaseUrl) {
    platformCredentials.TRIPJACK = {
      apiKey: tripjackApiKey,
      baseUrl: tripjackBaseUrl,
      omsBaseUrl: env.TRIPJACK_OMS_BASE_URL || undefined,
      proxyKey: env.TRIPJACK_PROXY_KEY,
    };
  }
  const supplierConfigs = supplierConfigsForTenant(tenant, platformCredentials);

  // TripJack is the primary supplier for this deployment. A configured Worker
  // secret activates an existing tenant row unless Admin explicitly saved the
  // flight-search toggle as disabled.
  if (!savedTripjack && platformCredentials.TRIPJACK) {
    const tripjackConfig = supplierConfigs.find((s) => s.name === "TRIPJACK");
    if (tripjackConfig) tripjackConfig.isEnabled = true;
  }

  // The Admin flight-search toggle is authoritative when a TripJack integration
  // has been saved. Its credentials override only TripJack, leaving every other
  // supplier's existing DB/secret resolution unchanged.
  if (savedTripjack) {
    const tripjackConfig = supplierConfigs.find((s) => s.name === "TRIPJACK");
    if (tripjackConfig) {
      tripjackConfig.isEnabled = savedTripjack.enabled === true;
      if ((savedTripjack.apiKey || env.TRIPJACK_PROXY_KEY) && tripjackBaseUrl) {
        tripjackConfig.credentials = {
          ...(tripjackConfig.credentials ?? {}),
          ...(savedTripjack.apiKey ? { apiKey: savedTripjack.apiKey } : {}),
          baseUrl: tripjackBaseUrl,
          proxyKey: env.TRIPJACK_PROXY_KEY,
        };
      }
    } else if (savedTripjack.enabled && (savedTripjack.apiKey || env.TRIPJACK_PROXY_KEY) && tripjackBaseUrl) {
      supplierConfigs.push({
        name: "TRIPJACK",
        isEnabled: true,
        priority: 20,
        credentials: {
          ...(savedTripjack.apiKey ? { apiKey: savedTripjack.apiKey } : {}),
          baseUrl: tripjackBaseUrl,
          proxyKey: env.TRIPJACK_PROXY_KEY,
        },
        timeoutMs: 15000,
        maxRetries: 0,
      });
    }
  }

  // Poomas Partner API (Admin → Flight Sources). It searches TripJack behind the
  // scenes, so it gets the same generous time budget.
  const poomas = await getPoomasSettings(env, tenantId).catch(() => null);
  if (poomas?.enabled && poomas.apiKey) {
    supplierConfigs.push({
      name: "POOMAS", isEnabled: true, priority: 30, maxRetries: 0, timeoutMs: TRIPJACK_SEARCH_TIMEOUT_MS,
      credentials: { apiKey: poomas.apiKey, baseUrl: poomas.baseUrl },
    });
  }

  // Akbar Travels (Admin → Flight Sources). The 48-hour Signature token is shared via KV.
  const akbar = await getAkbarSettings(env, tenantId).catch(() => null);
  if (akbar?.enabled && akbar.flightsUrl && akbar.clientId && akbar.password && akbar.apiKey) {
    const client = akbarClient(env, akbar);
    supplierConfigs.push({
      name: "AKBAR", isEnabled: true, priority: 40, maxRetries: 0, timeoutMs: TRIPJACK_SEARCH_TIMEOUT_MS,
      credentials: { ...akbar, gatewayKey: env.AKBAR_GATEWAY_KEY, getToken: (fresh?: boolean) => getAkbarToken(env, tenantId, client, fresh) },
    });
  }

  // TripJack international searches regularly take 15–25s and the gateway allows
  // 45s, so never cut TripJack off earlier than this, whatever the DB row says.
  for (const config of supplierConfigs) {
    if (config.name === "TRIPJACK") config.timeoutMs = Math.max(config.timeoutMs || 0, TRIPJACK_SEARCH_TIMEOUT_MS);
  }

  return { platformCredentials, supplierConfigs };
}

type LoggableSupplier = "TRIPJACK" | "RIYA" | "DUFFEL" | "GOOGLE_SERP" | "POOMAS" | "AKBAR";

// Writes failed / empty flight searches to supplier_api_logs so they show up in
// Admin → Supplier Logs. Successful searches are not logged to keep volume low.
// Search timing (compare search speed before / after changes). Every /api/search answer carries a
// Server-Timing header (total, suppliers, and per Akbar search: ExpressSearch, GetExpSearch polls), and
// the same goes to the Worker log as one "[search-timing]" JSON line. No prices or personal data.
export function searchTimingHeader(t: { cache: "hit" | "miss"; totalMs: number; prepMs?: number; suppliersMs?: number; afterMs?: number; diagnostics?: Record<string, SupplierDiagnostic> }): string {
  const parts = [`total;dur=${t.totalMs}`, `cache;desc="${t.cache}"`];
  // prep: before the suppliers are asked (settings, cache read); after: markup, manual fares, logs.
  if (t.prepMs !== undefined) parts.push(`prep;dur=${t.prepMs}`);
  if (t.suppliersMs !== undefined) parts.push(`suppliers;dur=${t.suppliersMs}`);
  if (t.afterMs !== undefined) parts.push(`after;dur=${t.afterMs}`);
  for (const [name, d] of Object.entries(t.diagnostics ?? {})) {
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    parts.push(`${key};dur=${d.durationMs}`);
    (d.timing ?? []).forEach((s, i) => {
      const n = (d.timing!.length > 1 ? `${key}${i + 1}` : key);
      parts.push(`${n}-express;dur=${s.expressMs}`, `${n}-polls;dur=${s.pollMs};desc="${s.polls} polls, ${s.finished ? "complete" : "unfinished"}"`);
    });
  }
  return parts.join(", ");
}

function logSearchTiming(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  t: { searchId: string; params: z.infer<typeof searchSchema>; cache: "hit" | "miss"; totalMs: number; prepMs?: number; suppliersMs?: number; afterMs?: number; diagnostics?: Record<string, SupplierDiagnostic>; fares: number },
) {
  try { c.header("Server-Timing", searchTimingHeader(t)); } catch { /* headers are best effort */ }
  console.info("[search-timing]", JSON.stringify({
    searchId: t.searchId, route: `${t.params.origin}-${t.params.destination}`, date: t.params.departureDate, tripType: t.params.tripType,
    cache: t.cache, totalMs: t.totalMs, prepMs: t.prepMs, suppliersMs: t.suppliersMs, afterMs: t.afterMs, fares: t.fares,
    suppliers: Object.fromEntries(Object.entries(t.diagnostics ?? {}).map(([k, d]) => [k, { ms: d.durationMs, ok: d.ok, fares: d.fareCount, ...(d.timing ? { steps: d.timing } : {}) }])),
  }));
}

function logSearchOutcome(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  tenantId: string,
  searchId: string,
  params: z.infer<typeof searchSchema> & { currency?: string },
  enabledSuppliers: string[],
  diagnostics: Record<string, SupplierDiagnostic>,
  fares: JourneyFare[] = [],
) {
  const db = c.get("db");
  const requestSummary = {
    origin: params.origin, destination: params.destination, departureDate: params.departureDate,
    returnDate: params.returnDate, tripType: params.tripType, cabinClass: params.cabinClass,
    ...(params.legs ? { legs: params.legs } : {}), fareType: params.fareType,
    pax: { adults: params.adults, children: params.children, infants: params.infants },
    currency: params.currency, enabledSuppliers,
  };
  const writes: Promise<void>[] = [];

  if (enabledSuppliers.length === 0) {
    writes.push(logSupplierCall(db, {
      tenantId, supplier: "TRIPJACK", endpoint: "flight-search", level: "ERROR", requestId: searchId,
      requestSummary, errorCode: "NO_SUPPLIER_ENABLED",
      errorMessage: "No live flight source is switched on, so only manual fares (if any) were searched. Switch one on: TripJack in Admin → Integrations; Akbar or Poomas in Admin → Flight Sources. Admin → Suppliers shows what search is using.",
    }));
  }

  for (const [supplier, d] of Object.entries(diagnostics)) {
    if (d.ok && d.fareCount > 0) continue;
    writes.push(logSupplierCall(db, {
      tenantId,
      supplier:        supplier as LoggableSupplier,
      endpoint:        "flight-search",
      level:           d.ok ? "WARN" : "ERROR",
      httpStatus:      d.httpStatus,
      requestId:       searchId,
      requestSummary:  { ...requestSummary, ...(d.endpoint ? { upstreamPath: d.endpoint } : {}) },
      responseSnippet: d.responseSnippet,
      errorCode:       d.ok ? "NO_RESULTS" : d.errorCode,
      errorMessage:    d.ok ? "Supplier responded successfully but returned 0 flights for this route/date." : d.errorMessage,
      durationMs:      d.durationMs,
    }));
  }

  // Round trip / multi-city results can only be booked from journey fares (TripJack
  // or Akbar fares carrying a tripKey). Anything else is dropped by the website's
  // journey page, so record why the customer saw "No flights found for this journey".
  const journey = journeyOutcome(params, fares, diagnostics);
  if (journey) {
    writes.push(logSupplierCall(db, {
      tenantId, supplier: journey.supplier, endpoint: "flight-search/journey", level: journey.level, requestId: searchId,
      requestSummary: { ...requestSummary, ...journey.summary },
      errorCode: journey.errorCode, errorMessage: journey.errorMessage,
    }));
  }

  if (writes.length) c.executionCtx.waitUntil(Promise.all(writes));
}

type JourneyFare = { supplier?: string; tripKey?: string };

// Sources whose fares the journey page can book leg by leg. A journey is booked from
// one source, so each source must cover every leg on its own.
export const JOURNEY_SUPPLIERS = ["AKBAR", "TRIPJACK"] as const;
type JourneySupplier = (typeof JOURNEY_SUPPLIERS)[number];

export function journeyOutcome(
  params: { tripType: string; returnDate?: string; legs?: unknown[] },
  fares: JourneyFare[],
  diagnostics: Record<string, SupplierDiagnostic>,
): { supplier: JourneySupplier; level: "WARN" | "ERROR"; errorCode: string; errorMessage: string; summary: Record<string, unknown> } | null {
  if (params.tripType !== "ROUNDTRIP" && params.tripType !== "MULTICITY") return null;

  const faresBySupplier: Record<string, number> = {};
  const tripKeys: Partial<Record<JourneySupplier, Record<string, number>>> = {};
  for (const f of fares) {
    const supplier = f.supplier ?? "UNKNOWN";
    faresBySupplier[supplier] = (faresBySupplier[supplier] ?? 0) + 1;
    if ((JOURNEY_SUPPLIERS as readonly string[]).includes(supplier) && f.tripKey) {
      const keys = (tripKeys[supplier as JourneySupplier] ??= {});
      keys[f.tripKey] = (keys[f.tripKey] ?? 0) + 1;
    }
  }
  const searched = JOURNEY_SUPPLIERS.filter((s) => diagnostics[s]);
  const bookable = Object.values(tripKeys).reduce((n, keys) => n + Object.values(keys!).reduce((m, v) => m + v, 0), 0);
  const summary = {
    totalFares: fares.length, journeyBookableFares: bookable, faresBySupplier, tripKeys,
    ...Object.fromEntries(JOURNEY_SUPPLIERS.map((s) => [s.toLowerCase(), diagnostics[s]
      ? { ok: diagnostics[s].ok, fareCount: diagnostics[s].fareCount, errorCode: diagnostics[s].errorCode }
      : "NOT_SEARCHED"])),
  };
  const primary: JourneySupplier = searched[0] ?? "AKBAR";

  if (bookable === 0) {
    const failed = searched.filter((s) => !diagnostics[s].ok);
    const reason = !searched.length
      ? "Neither Akbar nor TripJack was searched (switched off or no credentials). Round trip / multi-city can only be booked through Akbar or TripJack."
      : failed.length === searched.length
        ? failed.map((s) => `${s === "AKBAR" ? "Akbar" : "TripJack"} failed: ${diagnostics[s].errorMessage ?? diagnostics[s].errorCode ?? "unknown error"}.`).join(" ")
        : fares.length
          ? "Other sources returned fares, but none are Akbar / TripJack journey fares the journey page can book."
          : `${searched.map((s) => (s === "AKBAR" ? "Akbar" : "TripJack")).join(" and ")} responded successfully but returned no journey fares for these legs / dates.`;
    return { supplier: failed[0] ?? primary, level: "ERROR", errorCode: "JOURNEY_NO_BOOKABLE_FARES", errorMessage: `Customer saw "No flights found for this journey". ${reason}`, summary };
  }

  // Split journeys (domestic return / multi-city) need one list per leg; COMBO covers all legs at once.
  const legCount = params.legs?.length ?? (params.returnDate ? 2 : 1);
  const expected = params.tripType === "ROUNDTRIP" && !params.legs
    ? ["ONWARD", "RETURN"]
    : Array.from({ length: legCount }, (_, i) => String(i));
  const missingFor = (keys: Record<string, number>) => keys.COMBO ? [] :
    expected.filter((k) => !keys[k] && !(k === "0" && keys.ONWARD) && !(k === "1" && keys.RETURN));
  const covered = Object.entries(tripKeys).filter(([, keys]) => missingFor(keys!).length === 0);
  if (!covered.length) {
    const [supplier, keys] = Object.entries(tripKeys)[0] as [JourneySupplier, Record<string, number>];
    const missing = missingFor(keys);
    const name = supplier === "AKBAR" ? "Akbar" : "TripJack";
    return { supplier, level: "WARN", errorCode: "JOURNEY_LEG_MISSING", errorMessage: `${name} returned no fares for leg(s) ${missing.join(", ")}; the journey cannot be completed.`, summary: { ...summary, missingLegs: missing } };
  }
  return null;
}

export const searchRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

searchRoutes.post("/", zValidator("json", searchSchema, (result, c: Context<{ Bindings: Env; Variables: Variables }>) => {
  if (!result.success) {
    const body = result.data as Record<string, unknown> | undefined;
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
    console.error("[search] invalid request:", issues.join("; "));
    c.executionCtx.waitUntil(logSupplierCall(c.get("db"), {
      tenantId: c.get("tenantId"), supplier: "TRIPJACK", endpoint: "flight-search", level: "WARN",
      requestSummary: body ? {
        origin: body.origin, destination: body.destination, departureDate: body.departureDate,
        returnDate: body.returnDate, tripType: body.tripType, legs: body.legs,
      } : undefined,
      errorCode: "SEARCH_INVALID_REQUEST", errorMessage: issues.join("; ").slice(0, 500),
    }));
    return c.json(result, 400);
  }
}), async (c) => {
  const { agentNumber, ...params } = c.req.valid("json");
  const tenantId = c.get("tenantId");
  const searchId = crypto.randomUUID();
  try {
    const leadAgent = await resolveLeadAgent(c, agentNumber);
    const res = await runSearch(c, params, searchId);
    return leadAgent ? await withAgentCurrency(c, res, leadAgent) : res;
  } catch (err) {
    // Unexpected crash (config/KV/DB/code bug) — surface it in Admin logs, not just Worker logs.
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[search] ${searchId} failed:`, err);
    c.executionCtx.waitUntil(logSupplierCall(c.get("db"), {
      tenantId, supplier: "TRIPJACK", endpoint: "flight-search", level: "ERROR", requestId: searchId,
      requestSummary: {
        origin: params.origin, destination: params.destination, departureDate: params.departureDate,
        returnDate: params.returnDate, tripType: params.tripType, ...(params.legs ? { legs: params.legs } : {}),
      },
      errorCode: "SEARCH_CRASHED", errorMessage: message,
      responseSnippet: err instanceof Error ? err.stack?.slice(0, 800) : undefined,
    }));
    return c.json({ error: "Flight search failed", searchId }, 500);
  }
});

// Leadvyne Live Agency traffic: count the search for the agency and add prices in its currency.
async function resolveLeadAgent(c: Context<{ Bindings: Env; Variables: Variables }>, bodyNumber?: string) {
  const n = agentNumberFrom(c, { agentNumber: bodyNumber });
  if (!n) return null;
  try {
    const agent = await resolveAgentNumber(c.env, c.get("db"), c.get("tenantId"), n);
    if (agent && agent.status === "APPROVED") {
      c.executionCtx.waitUntil(trackAgentActivity(c.get("db"), c.get("tenantId"), agent.id, "searches").catch((err) => console.error("[agent-activity]", err)));
    }
    return agent;
  } catch (err) {
    console.error("[search] agent number lookup failed", err);   // never blocks the search
    return null;
  }
}

export async function withAgentCurrency(c: Context<{ Bindings: Env; Variables: Variables }>, res: Response, agent: ResolvedAgent) {
  if (!res.ok) return res;
  const data = await res.json() as { fares?: { totalFare?: number; displayPrice?: number; currency?: string }[] };
  const fx = await getFx(c.env, c.get("tenantId"), c.executionCtx);
  const cur = agent.currency;
  const rate = cur === "INR" ? 1 : fx.rates[cur as ForeignCurrency] ?? null;
  const decimals = ["OMR", "KWD", "BHD"].includes(cur) ? 3 : 2;
  const conv = (inr: number) => rate ? Math.ceil((inr / rate) * 10 ** decimals - 1e-9) / 10 ** decimals : null;
  return c.json({
    ...data,
    agent: { number: agent.number, businessName: agent.businessName, currency: cur, status: agent.status },
    agentCurrency: { code: cur, inrPerUnit: rate, available: Boolean(rate) },
    fares: (data.fares ?? []).map((f) => {
      const inr = Number(f.displayPrice ?? f.totalFare ?? 0);
      const amount = (f.currency ?? "INR") === "INR" ? conv(inr) : null;
      return amount === null ? f : { ...f, agentPrice: { amount, currency: cur } };
    }),
  }, res.status as 200);
}

async function runSearch(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  params: z.infer<typeof searchSchema>,
  searchId: string,
) {
  const searchStarted = Date.now();
  const tenant = c.get("tenant");
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(c.env, tenant, tenantId);
  const sessionId = c.get("userId") ?? c.req.header("X-Session-ID") ?? null;
  let currency = params.currency as string | undefined;

  // Session preferences are optional. KV trouble must never block live supplier search.
  if (!currency && sessionId) {
    try {
      const prefs = await c.env.SESSIONS_KV.get(`session_prefs:${tenantId}:${sessionId}`, "json") as { currency?: string } | null;
      currency = prefs?.currency;
    } catch (err) {
      console.error("[search] session preference KV unavailable", err);
    }
  }
  currency = currency ?? (tenant.defaultCurrency as string);
  // GCC display currencies (SAR, QAR…) are converted on the website from the INR fares: search in INR.
  if (!["INR", "AED", "USD"].includes(currency)) currency = "INR";
  const searchCurrency = currency as "INR" | "AED" | "USD";

  const availableSuppliers = supplierConfigs.filter((s) => s.isEnabled).map((s) => s.name);
  const credentialAvailability = {
    RIYA:        false,  // temporarily disabled
    TRIPJACK:    Boolean(platformCredentials.TRIPJACK || supplierConfigs.find((s) => s.name === "TRIPJACK")?.credentials),
    DUFFEL:      false,  // temporarily disabled
    GOOGLE_SERP: false,  // temporarily disabled
  };

  const trialKey = sessionId ? `serp_trials:${tenantId}:${sessionId}` : null;
  if (trialKey && supplierConfigs.some((s) => s.name === "GOOGLE_SERP" && s.isEnabled)) {
    c.executionCtx.waitUntil((async () => {
      try {
        const raw = await c.env.SESSIONS_KV.get(trialKey);
        const count = raw ? parseInt(raw, 10) : 0;
        await c.env.SESSIONS_KV.put(trialKey, String(count + 1), { expirationTtl: SERP_TRIAL_TTL });
      } catch (err) {
        console.error("[search] SERP analytics KV unavailable", err);
      }
    })());
  }

  // Agency callers get their own net / selling prices — added per request, never cached.
  const agentId = await optionalAgentId(c);

  // Partner API offers are booked one by one, so each carries its journey's full markup
  // (lib/markup.ts priceSearchFares standalone): cached separately from the website's results.
  const standalone = Boolean((c as any).get("partnerApiKeyId"));
  const pax = { adults: params.adults, children: params.children, infants: params.infants };
  const cacheKey = `fares:${tenantId}:${JSON.stringify({ ...params, currency, ...(standalone ? { standalone } : {}) })}`;
  try {
    const cached = await c.env.FARE_CACHE_KV.get(cacheKey, "json") as {
      fares?: unknown[];
      supplierErrors?: Record<string, string>;
    } | null;
    if (cached && Array.isArray(cached.fares) && cached.fares.length > 0 && !cached.supplierErrors) {
      logSearchTiming(c, { searchId, params, cache: "hit", totalMs: Date.now() - searchStarted, fares: cached.fares.length });
      // Keep the original live search's id so a booking links to its TripJack logs.
      return c.json({
        ...cached, fromCache: true, searchId: (cached as { searchId?: string }).searchId ?? searchId,
        ...(agentId ? { fares: await agentFares(c, tenantId, agentId, cached.fares as AgentFare[], pax) } : {}),
      });
    }
  } catch (err) {
    console.error("[search] fare cache read unavailable; continuing live", err);
  }

  // Zamra's own price list (Admin → Manual Fares) and the markup rules don't depend on the supplier
  // results: read them from the database while the suppliers search, not after. A database problem
  // never fails the search (handled where they are used below).
  const manualFaresLoad = searchManualFares(c.env, db, tenantId, params).catch((err) => {
    console.error("[search] manual fares unavailable", err);
    return [];
  });
  const markupRulesLoad = (async () => {
    const { markupRules } = await import("@zamrabooking/db/schema");
    const { eq } = await import("drizzle-orm");
    return db.select().from(markupRules).where(eq(markupRules.tenantId, tenantId));
  })().then((rules) => ({ rules }), (error: unknown) => ({ error }));

  // Capture the raw TripJack exchange(s) for this search (certification logs).
  const collector = collectExchanges();
  const suppliersStarted = Date.now();
  const prepMs = suppliersStarted - searchStarted;
  const result = await searchFares(
    {
      ...params, currency: searchCurrency,
      legs: params.legs?.map((l) => ({ origin: l.origin, destination: l.destination, date: l.departureDate })),
    },
    supplierConfigs.map((s) => (s.name === "TRIPJACK" || s.name === "AKBAR") && s.credentials ? { ...s, credentials: { ...s.credentials, recorder: collector.recorder } } : s),
    { platformCredentials: { ...platformCredentials, ...(platformCredentials.TRIPJACK ? { TRIPJACK: { ...platformCredentials.TRIPJACK, recorder: collector.recorder } as typeof platformCredentials.TRIPJACK } : {}) } },
  );
  const suppliersMs = Date.now() - suppliersStarted;
  // Akbar's WebSettings runs after the answer (nothing waits for it); the search's request / response
  // files are stored once it has finished, so they include it.
  persistInBackground(c, Promise.allSettled(result.background ?? []).then(() => persistExchanges(c.env, db, tenantId, collector.exchanges, { searchId })));

  // Zamra's own price list (Admin → Manual Fares), read while the suppliers searched.
  const manualFares = await manualFaresLoad;
  if (manualFares.length) {
    result.fares = [...result.fares, ...manualFares].sort((a, b) => a.totalFare - b.totalFare);
  }
  // Remember Poomas / Akbar prices so a booking is charged what was shown.
  if (result.fares.some((f) => f.supplier === "POOMAS" || f.supplier === "AKBAR")) {
    c.executionCtx.waitUntil(rememberOfflineFares(c.env, tenantId, result.fares, params)
      .catch((err) => console.error("[search] could not remember Poomas / Akbar fares", err)));
  }

  // Markup is optional for availability. If DB/schema/rule loading fails, return the
  // supplier fare unchanged rather than converting a healthy flight search into HTTP 500.
  let pricedFares = result.fares.map((fare) => ({ ...fare, displayPrice: fare.totalFare, markup: undefined }));
  try {
    const { priceSearchFares } = await import("../lib/markup.js");
    const loaded = await markupRulesLoad;   // read while the suppliers searched
    if ("error" in loaded) throw loaded.error;
    const rules = loaded.rules;
    // Company-wide rules only: agency rules apply to that agency's own searches. Per passenger,
    // once per journey (lib/markup.ts).
    pricedFares = priceSearchFares(result.fares, rulesFor(rules, null), { pax, standalone })
      .map((fare) => ({ ...fare, markup: undefined }));
  } catch (err) {
    console.error("[search] markup unavailable; returning raw supplier prices", err);
  }

  logSearchOutcome(c, tenantId, searchId, { ...params, currency: searchCurrency }, availableSuppliers, result.diagnostics ?? {}, pricedFares);
  logSearchTiming(c, { searchId, params, cache: "miss", totalMs: Date.now() - searchStarted, prepMs, suppliersMs, afterMs: Date.now() - suppliersStarted - suppliersMs, diagnostics: result.diagnostics ?? {}, fares: pricedFares.length });

  const hasErrors = Object.keys(result.errors).length > 0;
  const response = {
    searchId,
    fares: pricedFares,
    usedSuppliers: manualFares.length ? [...result.usedSuppliers, "MANUAL"] : result.usedSuppliers,
    availableSuppliers,
    credentialAvailability,
    isIndicative: result.isIndicative,
    ...(hasErrors ? { supplierErrors: result.errors } : {}),
    disclaimer: result.isIndicative
      ? "Some results are indicative Google Flights fares and cannot be booked directly. Contact an agent to confirm availability and price."
      : undefined,
  };

  // Cache is an optimization only. Never fail the customer request because KV failed.
  c.executionCtx.waitUntil((async () => {
    try {
      // A supplier that hadn't finished (Akbar not "Completed"): don't repeat a partial list to the next
      // customers for 5 minutes — their search asks again.
      const incomplete = Object.values(result.diagnostics ?? {}).some((d) => d.incomplete);
      if (pricedFares.length > 0 && !hasErrors && !incomplete) {
        await c.env.FARE_CACHE_KV.put(cacheKey, JSON.stringify(response), { expirationTtl: 300 });
      } else {
        await c.env.FARE_CACHE_KV.delete(cacheKey);
      }
    } catch (err) {
      console.error("[search] fare cache write unavailable", err);
    }
  })());

  // Price calendar + fare alerts learn from every live search (best effort).
  if (pricedFares.length > 0) {
    c.executionCtx.waitUntil((async () => {
      try {
        // Keyed by the fares' own currency (TripJack prices in INR even for an AED search):
        // the website converts calendar prices to the visitor's currency.
        const fareCurrency = String(pricedFares[0]?.currency ?? currency);
        // Fare history (lowest fare per day) is independent: its failure never blocks the alerts.
        await recordFareHistory(db, tenantId, { ...params, currency: fareCurrency }, pricedFares)
          .catch((err) => console.error("[search] fare history update failed", err));
        // Akbar special fares (AKB-SPCL) for the view-only AKBAR SPLR FARES sheet (docs/akbar-special-sheet.md).
        if (pricedFares.some(isAkbarSpecial)) {
          await recordAkbarSpecialFares(db, tenantId, { ...params, currency: fareCurrency }, pricedFares)
            .catch((err) => console.error("[search] Akbar special fares update failed", err));
        }
        const due = await recordFareObservation(c.env.FARE_CACHE_KV, tenantId, { ...params, currency: fareCurrency }, pricedFares);
        if (due.length) await sendFareAlerts(c.env, db, due);
      } catch (err) {
        console.error("[search] price calendar / fare alert update failed", err);
      }
    })());
  }

  return c.json(agentId ? { ...response, fares: await agentFares(c, tenantId, agentId, response.fares as AgentFare[], pax) } : response);
}

type AgentFare = { totalFare: number; displayPrice?: number; airline?: string; origin?: string; destination?: string; cabinClass?: string; supplier?: string; tripKey?: string };

// Agency view of a result set: company price (including rules for this agency),
// plus parents' markups = NET (what the agency pays); plus its own markup = SELLING.
async function agentFares(c: Context<{ Bindings: Env; Variables: Variables }>, tenantId: string, agentId: string, fares: AgentFare[], pax: { adults: number; children?: number; infants?: number }) {
  try {
    const db = c.get("db");
    const { applyMarkup, isJourneyContinuation } = await import("../lib/markup.js");
    const { markupRules } = await import("@zamrabooking/db/schema");
    const { eq } = await import("drizzle-orm");
    const rules = await db.select().from(markupRules).where(eq(markupRules.tenantId, tenantId));
    const ownRules = rules.some((r) => r.agentId === agentId);
    const pricing = await agentPricing(c.env, db, tenantId, agentId);
    return fares.map((f) => {
      const company = ownRules ? applyMarkup(f as never, rulesFor(rules, agentId), { pax, continuation: isJourneyContinuation(f.tripKey) }) : (f.displayPrice ?? f.totalFare);
      const p = pricing.price(company);
      return { ...f, displayPrice: p.net, netPrice: p.net, sellingPrice: p.selling, agentMarkup: Math.round((p.net - company) * 100) / 100 };
    });
  } catch (err) {
    console.error("[search] agent pricing unavailable; showing company prices", err);
    return fares;
  }
}

// Display/payment conversion rate (INR per 1 AED) set by admin; null = AED payment off.
// Display / payment rates (INR per 1 unit) from the automatic exchange-rate tool.
searchRoutes.get("/fx", async (c) => {
  const fx = await getFx(c.env, c.get("tenantId"), c.executionCtx);
  return c.json({ base: "INR", unit: "INR per 1 unit", rates: fx.rates, updatedAt: fx.autoUpdatedAt }, 200, { "Cache-Control": "no-store" });
});

// Safe operational status: exposes only booleans/names, never secret values.
searchRoutes.get("/status", async (c) => {
  const tenant = c.get("tenant");
  return c.json({
    tenant: tenant.slug,
    enabledSuppliers: tenant.supplierConfigs.filter((s) => s.isEnabled).map((s) => s.supplier),
    platformSecrets: {
      RIYA:        false,  // temporarily disabled
      TRIPJACK:    Boolean(c.env.TRIPJACK_API_BASE_URL && (c.env.TRIPJACK_API_KEY || c.env.TRIPJACK_PROXY_KEY)),
      DUFFEL:      false,  // temporarily disabled
      GOOGLE_SERP: false,  // temporarily disabled
    },
  });
});

// Review availability; a failed check does not establish that a fare expired.
searchRoutes.post("/validate-fare", async (c) => {
  const { fareId, supplier } = await c.req.json<{ fareId: string; supplier: string }>();
  if (!fareId || !supplier) return c.json({ error: "fareId and supplier required" }, 400);

  if (supplier === "TRIPJACK") {
    const { TripjackClient } = await import("@zamrabooking/suppliers");
    const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(c.env, c.get("tenant"), c.get("tenantId"));
    const config = supplierConfigs.find((s) => s.name === "TRIPJACK");
    if (!config?.isEnabled) return c.json({ valid: false, reason: "unavailable" });
    const creds = { ...(platformCredentials.TRIPJACK ?? {}), ...(config.credentials ?? {}) };
    const client = new TripjackClient(creds);
    try {
      const result = await client.validateFare(fareId);
      return c.json({ valid: true, bookingId: result.bookingId });
    } catch (err: any) {
      if (err?.code === "FARE_EXPIRED") {
        return c.json({ valid: false, reason: "expired", requestId: err.requestId }, 200);
      }
      return c.json({ valid: false, reason: "unavailable", requestId: err?.requestId, message: "We couldn't verify this fare right now." }, 200);
    }
  }

  // Other suppliers — treat as always valid (they don't expire the same way)
  return c.json({ valid: true });
});

// Debug endpoint — returns the raw TripJack search response for a given route.
// Restricted to admin/internal use; exposes no payment or PII data.
searchRoutes.get("/debug-tripjack", async (c) => {
  const origin      = (c.req.query("origin")      ?? "").toUpperCase();
  const destination = (c.req.query("destination")  ?? "").toUpperCase();
  const date        = c.req.query("date") ?? new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  if (!origin || !destination) return c.json({ error: "origin and destination required" }, 400);

  const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(c.env, c.get("tenant"), c.get("tenantId"));
  const config = supplierConfigs.find((s) => s.name === "TRIPJACK");
  if (!config?.isEnabled) return c.json({ error: "TRIPJACK not enabled", credentialAvailability: platformCredentials.TRIPJACK });

  const { TripjackClient } = await import("@zamrabooking/suppliers");
  const creds = { ...(platformCredentials.TRIPJACK ?? {}), ...(config.credentials ?? {}) };
  const resolvedBaseUrl = (creds.baseUrl as string | undefined)?.replace(/\/+$/, "") ?? "(not set)";
  const usingGateway    = Boolean(creds.proxyKey);
  const client = new TripjackClient(creds);
  try {
    // Use client.search() so path selection mirrors production exactly.
    const raw = await (client as any).search({ origin, destination, departureDate: date, adults: 1, children: 0, infants: 0, cabinClass: "ECONOMY", tripType: "ONEWAY", currency: "INR" }) as Record<string, unknown>;
    const response    = (raw.data ?? raw.result ?? raw) as Record<string, unknown>;
    const tripInfos   = (response.searchResult as any)?.tripInfos ?? null;
    const keys        = tripInfos ? Object.keys(tripInfos) : null;
    const counts: Record<string, number> = {};
    if (tripInfos) {
      for (const k of Object.keys(tripInfos)) counts[k] = Array.isArray(tripInfos[k]) ? (tripInfos[k] as unknown[]).length : -1;
    }
    return c.json({
      resolvedBaseUrl,
      usingGateway,
      status:          response.status,
      tripInfoKeys:    keys,
      tripInfoCounts:  counts,
      hasSearchResult: !!response.searchResult,
      firstTrip:       tripInfos ? (Object.values(tripInfos).find(Array.isArray) as unknown[] | undefined)?.[0] ?? null : null,
    });
  } catch (err: any) {
    return c.json({ resolvedBaseUrl, usingGateway, error: err.message ?? String(err), stack: err.stack?.slice(0, 500) }, 200);
  }
});

searchRoutes.get("/fare-rules/:fareId", async (c) => {
  const { fareId } = c.req.param();
  const supplier = (c.req.query("supplier") ?? "TRIPJACK").toUpperCase();
  if (supplier !== "TRIPJACK") return c.json({ fareRules: [] });
  const tenantId = c.get("tenantId");
  // Cancellation / date-change rules for one fare option (cached 30 min).
  const cacheKey = `fare_rules:${tenantId}:${fareId}`;
  const cached = await c.env.FARE_CACHE_KV.get(cacheKey, "json").catch(() => null);
  if (cached) return c.json({ fareRules: cached, cached: true });
  const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(c.env, c.get("tenant"), tenantId);
  const config = supplierConfigs.find((s) => s.name === "TRIPJACK");
  if (!config?.isEnabled) return c.json({ fareRules: [], error: "Fare rules aren't available right now." });
  const { TripjackClient, parseTripjackFareRules } = await import("@zamrabooking/suppliers");
  try {
    const client = new TripjackClient({ ...(platformCredentials.TRIPJACK ?? {}), ...(config.credentials ?? {}) });
    const rules = parseTripjackFareRules(await client.fareRules(fareId));
    if (rules.length) c.executionCtx.waitUntil(c.env.FARE_CACHE_KV.put(cacheKey, JSON.stringify(rules), { expirationTtl: 1800 }).catch(() => {}));
    return c.json({ fareRules: rules });
  } catch (err) {
    console.error("[fare-rules]", err);
    return c.json({ fareRules: [], error: "The airline's fare rules couldn't be loaded. Check them before booking." });
  }
});
