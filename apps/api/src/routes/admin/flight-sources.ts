// Admin → Flight Sources: Akbar Travels and Poomas API settings (full admins),
// and the manual fares price table + Google Sheet sync (also staff with the
// "manual_fares" section). See lib/flight-sources.ts.

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { manualFares } from "@zamrabooking/db/schema";
import { AkbarError, normalizeAkbarSearch, PoomasAdapter, searchTui } from "@zamrabooking/suppliers";
import type { Env, Variables } from "../../types.js";
import { logSupplierCall } from "../../lib/supplier-logger.js";
import { collectExchanges, persistExchanges, persistInBackground } from "../../lib/api-exchanges.js";
import {
  akbarClient, getAkbarSettings, getAkbarToken, getManualSettings, getPoomasSettings, saveAkbarSettings, saveManualSettings, savePoomasSettings,
  SHEET_COLUMNS, sheetCsvUrl, syncManualFaresSheet, validateManualFare,
} from "../../lib/flight-sources.js";
import { groupFareHasBookings, groupSeatStats, validateGroupFareFields } from "../../lib/group-fares.js";
import { audit } from "../../lib/agent-program.js";
import { normalizeWaPhone } from "../../lib/whatsapp-cloud.js";
import {
  createSheetButtonKey, decideFlightCheck, getGroupSheetSettings, removeSheetButtonKey, sheetButtonInfo, groupSheetStatus, listFlightChecks, saveGroupSheetSettings, serviceAccountEmail, syncGroupSheet,
} from "../../lib/group-sheet.js";
import { sheetRef } from "../../lib/google-sheets.js";
import { akbarSpecialCounts, getAkbarSheetSettings, saveAkbarSheetSettings, writeAkbarSpecialSheet } from "../../lib/akbar-special-sheet.js";

import { GROUP_REQUEST_STATUSES, GROUP_REQUEST_STATUS_KEYS, NOTE_KINDS, getGroupRequest, listGroupRequests, updateGroupRequest } from "../../lib/group-requests.js";

export const flightSourcesAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const mask = (v: string) => (!v ? "" : v.length > 8 ? `${v.slice(0, 4)}${"•".repeat(Math.min(v.length - 8, 12))}${v.slice(-4)}` : "•".repeat(v.length));

const fullAdminOnly = (role: string | undefined) => {
  if (role !== "SUPER_ADMIN" && role !== "TENANT_ADMIN") throw new HTTPException(403, { message: "Only admins can change supplier settings." });
};

flightSourcesAdminRoutes.get("/", async (c) => {
  const tenantId = c.get("tenantId");
  const [akbar, poomas, manual] = await Promise.all([
    getAkbarSettings(c.env, tenantId), getPoomasSettings(c.env, tenantId), getManualSettings(c.env, tenantId),
  ]);
  return c.json({
    akbar: { ...akbar, password: mask(akbar.password), apiKey: mask(akbar.apiKey), key: mask(akbar.key), gatewayKeySet: !!c.env.AKBAR_GATEWAY_KEY,
      productionBookingApproved: c.env.AKBAR_API_BOOKING_PRODUCTION === "approved" },
    poomas: { ...poomas, apiKey: mask(poomas.apiKey) },
    manual,
    sheetColumns: SHEET_COLUMNS,
  });
});

// Secrets left blank (or still masked) keep their saved value.
const keep = (next: string | undefined, saved: string) => (next && !next.includes("•") ? next.trim() : saved);

const url = z.string().trim().url().or(z.literal(""));

flightSourcesAdminRoutes.put("/akbar", zValidator("json", z.object({
  enabled:     z.boolean(),
  environment: z.enum(["UAT", "PRODUCTION"]),
  utilsUrl:    url,
  flightsUrl:  url,
  merchantId:  z.string().trim().max(50),
  apiKey:      z.string().max(500).optional(),
  clientId:    z.string().trim().max(200),
  password:    z.string().max(500).optional(),
  agentCode:   z.string().trim().max(100),
  browserKey:  z.string().trim().max(200),
  key:         z.string().max(500).optional(),
  clearKey:    z.boolean().optional(),   // live credentials have no Key: drop the saved test one
  gatewayUrl:  url,
  apiBooking:  z.enum(["OFF", "MANUAL", "AUTO"]).default("OFF"),
  roundTripFares: z.enum(["OFF", "ON"]).default("OFF"),
  contactAddress:     z.string().trim().max(200).default(""),
  contactCity:        z.string().trim().max(80).default(""),
  contactState:       z.string().trim().max(80).default(""),
  contactPin:         z.string().trim().max(12).default(""),
  contactCountryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).default("IN"),
})), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const body = c.req.valid("json");
  const saved = await getAkbarSettings(c.env, c.get("tenantId"));
  const { clearKey, ...fields } = body;
  const next = {
    ...fields,
    utilsUrl: body.utilsUrl.replace(/\/+$/, ""), flightsUrl: body.flightsUrl.replace(/\/+$/, ""), gatewayUrl: body.gatewayUrl.replace(/\/+$/, ""),
    password: keep(body.password, saved.password), apiKey: keep(body.apiKey, saved.apiKey), key: clearKey ? "" : keep(body.key, saved.key),
  };
  if (next.enabled && !(next.utilsUrl && next.flightsUrl && next.merchantId && next.apiKey && next.clientId && next.password && next.browserKey)) {
    return c.json({ error: "Fill in both URLs, MerchantID, ApiKey, ClientID, Password and BrowserKey before turning Akbar on." }, 400);
  }
  await saveAkbarSettings(c.env, c.get("tenantId"), next);
  return c.json({ ok: true });
});

const akbarFailure = (err: unknown) => err instanceof AkbarError
  ? { error: err.message, httpStatus: err.statusCode, response: err.responseSnippet }
  : { error: err instanceof Error ? err.message : String(err) };

// Akbar's raw calls from these Admin buttons go to API Logs → request / response files.
function recordedAkbarClient(c: any, s: Awaited<ReturnType<typeof getAkbarSettings>>) {
  const collector = collectExchanges();
  const client = akbarClient(c.env, { ...s, recorder: collector.recorder } as typeof s);
  const save = () => persistInBackground(c, persistExchanges(c.env, c.get("db"), c.get("tenantId"), collector.exchanges, { requestId: `admin-akbar-${crypto.randomUUID()}` }));
  return { client, save };
}

// Asks Akbar for a fresh Signature token with the saved credentials.
flightSourcesAdminRoutes.post("/akbar/token", async (c) => {
  fullAdminOnly(c.get("userRole"));
  const tenantId = c.get("tenantId");
  const s = await getAkbarSettings(c.env, tenantId);
  const { client: tokenClient, save } = recordedAkbarClient(c, s);
  const started = Date.now();
  try {
    const t = await getAkbarToken(c.env, tenantId, tokenClient, true);
    await logSupplierCall(c.get("db"), { tenantId, supplier: "AKBAR", endpoint: "/Utils/Signature", level: "INFO", durationMs: Date.now() - started });
    return c.json({ ok: true, clientId: t.clientId, durationMs: Date.now() - started });
  } catch (err) {
    const f = akbarFailure(err);
    await logSupplierCall(c.get("db"), { tenantId, supplier: "AKBAR", endpoint: "/Utils/Signature", level: "ERROR", httpStatus: f.httpStatus, errorMessage: f.error, responseSnippet: f.response, durationMs: Date.now() - started });
    return c.json({ ok: false, ...f, durationMs: Date.now() - started });
  } finally {
    save();
  }
});

// The gateway's public outbound IP: the one to send Akbar for whitelisting.
flightSourcesAdminRoutes.post("/akbar/egress-ip", zValidator("json", z.object({ gatewayUrl: z.string().trim().url() })), async (c) => {
  fullAdminOnly(c.get("userRole"));
  if (!c.env.AKBAR_GATEWAY_KEY) return c.json({ ok: false, error: "Add the AKBAR_GATEWAY_KEY secret to the Cloudflare Worker first." });
  try {
    const res = await fetch(`${c.req.valid("json").gatewayUrl.replace(/\/+$/, "")}/egress-ip`, {
      headers: { "X-Zamra-Gateway-Key": c.env.AKBAR_GATEWAY_KEY }, signal: AbortSignal.timeout(10_000),
    });
    const d = await res.json().catch(() => ({})) as { ip?: string; error?: string };
    return d.ip ? c.json({ ok: true, ip: d.ip }) : c.json({ ok: false, error: d.error ?? `Gateway answered HTTP ${res.status}` });
  } catch (err) {
    return c.json({ ok: false, error: `Couldn't reach the gateway: ${err instanceof Error ? err.message : String(err)}` });
  }
});

// One ExpressSearch (+ GetExpSearch until complete). Returns the fares Zamra read from it
// and the raw response, so both can be checked against Akbar's portal.
flightSourcesAdminRoutes.post("/akbar/test", zValidator("json", z.object({
  origin:        z.string().length(3).toUpperCase(),
  destination:   z.string().length(3).toUpperCase(),
  departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const tenantId = c.get("tenantId");
  const p = c.req.valid("json");
  const s = await getAkbarSettings(c.env, tenantId);
  const { client, save } = recordedAkbarClient(c, s);
  const started = Date.now();
  const params = { ...p, adults: 1, children: 0, infants: 0, cabinClass: "ECONOMY" as const, tripType: "ONEWAY" as const, currency: "INR" as const };
  try {
    let token = await getAkbarToken(c.env, tenantId, client);
    const result = await client.search(params, token).catch(async (err) => {
      // A cached token Akbar no longer accepts: get a new one and retry once.
      if (!(err instanceof AkbarError && err.statusCode === 401)) throw err;
      token = await getAkbarToken(c.env, tenantId, client, true);
      return client.search(params, token);
    });
    const raw = JSON.stringify(result.data);
    const fares = normalizeAkbarSearch(result.data, "ECONOMY");
    const cheapest = fares.reduce<(typeof fares)[number] | null>((min, f) => (!min || f.totalFare < min.totalFare ? f : min), null);
    await logSupplierCall(c.get("db"), {
      tenantId, supplier: "AKBAR", endpoint: "/flights/ExpressSearch", level: "INFO", requestSummary: p,
      responseSnippet: raw, durationMs: Date.now() - started,
    });
    return c.json({
      ok: true, completed: result.completed, polls: result.polls, tui: searchTui(result.data),
      fares: fares.length,
      cheapest: cheapest && {
        airline: cheapest.airlineName, flight: `${cheapest.airline} ${cheapest.flightNumber}`,
        departure: cheapest.departureTime, arrival: cheapest.arrivalTime, price: cheapest.totalFare,
      },
      response: raw.slice(0, 6000), responseLength: raw.length, durationMs: Date.now() - started,
    });
  } catch (err) {
    const f = akbarFailure(err);
    await logSupplierCall(c.get("db"), {
      tenantId, supplier: "AKBAR", endpoint: err instanceof AkbarError && err.endpoint ? err.endpoint : "/flights/ExpressSearch", level: "ERROR",
      httpStatus: f.httpStatus, errorMessage: f.error, responseSnippet: f.response, requestSummary: p, durationMs: Date.now() - started,
    });
    return c.json({ ok: false, ...f, durationMs: Date.now() - started });
  } finally {
    save();   // the token and search calls, retry included
  }
});

flightSourcesAdminRoutes.put("/poomas", zValidator("json", z.object({
  enabled: z.boolean(),
  apiKey:  z.string().max(500).optional(),
  baseUrl: z.string().trim().url(),
})), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const body = c.req.valid("json");
  const saved = await getPoomasSettings(c.env, c.get("tenantId"));
  const apiKey = keep(body.apiKey, saved.apiKey);
  if (body.enabled && !apiKey) return c.json({ error: "Add the Poomas API key before turning Poomas on." }, 400);
  await savePoomasSettings(c.env, c.get("tenantId"), { enabled: body.enabled, apiKey, baseUrl: body.baseUrl.replace(/\/+$/, "") });
  return c.json({ ok: true });
});

// Runs one live Poomas search with the saved key, to check the connection.
flightSourcesAdminRoutes.post("/poomas/test", zValidator("json", z.object({
  origin:        z.string().length(3).toUpperCase(),
  destination:   z.string().length(3).toUpperCase(),
  departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const p = c.req.valid("json");
  const s = await getPoomasSettings(c.env, c.get("tenantId"));
  if (!s.apiKey) return c.json({ ok: false, error: "Save the Poomas API key first." }, 400);
  const started = Date.now();
  try {
    const fares = await new PoomasAdapter({ apiKey: s.apiKey, baseUrl: s.baseUrl }).search({
      ...p, adults: 1, children: 0, infants: 0, cabinClass: "ECONOMY", tripType: "ONEWAY", currency: "INR",
    });
    const cheapest = fares.reduce<number | null>((min, f) => (min === null || f.totalFare < min ? f.totalFare : min), null);
    return c.json({ ok: true, fares: fares.length, cheapest, durationMs: Date.now() - started });
  } catch (err) {
    return c.json({ ok: false, error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - started });
  }
});

flightSourcesAdminRoutes.put("/manual", zValidator("json", z.object({
  enabled:  z.boolean(),
  sheetUrl: z.string().trim().max(1000),
  autoSync: z.boolean(),
  groupFares: z.boolean().optional(),   // group fares on the website (Admin → Manual fares)
  // Staff WhatsApp numbers for paid group bookings (Admin → Manual fares); up to 5.
  groupAlertPhones: z.array(z.string().trim().max(24)).max(5).optional(),
})), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const body = c.req.valid("json");
  if (body.groupAlertPhones) {
    const phones = body.groupAlertPhones.filter(Boolean);
    const bad = phones.find((p) => !normalizeWaPhone(p));
    if (bad) return c.json({ error: `"${bad}" is not a valid WhatsApp number. Use a 10-digit Indian mobile or +country code.` }, 400);
    body.groupAlertPhones = [...new Set(phones.map((p) => `+${normalizeWaPhone(p)}`))];
  }
  if (body.sheetUrl && !sheetCsvUrl(body.sheetUrl)) return c.json({ error: "The sheet link must be an https:// Google Sheets link." }, 400);
  const saved = await getManualSettings(c.env, c.get("tenantId"));
  await saveManualSettings(c.env, c.get("tenantId"), { ...saved, ...body });
  if (body.groupFares !== undefined && body.groupFares !== !!saved.groupFares) {
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: body.groupFares ? "GROUP_FARES_ENABLED" : "GROUP_FARES_DISABLED",
      entity: "ManualFareSettings", entityId: c.get("tenantId"), before: { groupFares: !!saved.groupFares }, after: { groupFares: body.groupFares } });
  }
  const before = (saved.groupAlertPhones ?? []).join(",");
  if (body.groupAlertPhones && body.groupAlertPhones.join(",") !== before) {
    await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "GROUP_ALERT_PHONES_CHANGED",
      entity: "ManualFareSettings", entityId: c.get("tenantId"), before: { groupAlertPhones: saved.groupAlertPhones ?? [] }, after: { groupAlertPhones: body.groupAlertPhones } });
  }
  return c.json({ ok: true });
});

// ── Group fares sheet (lib/group-sheet.ts, docs/group-sheet.md) ─────────────────

flightSourcesAdminRoutes.get("/group-sheet", async (c) => {
  const tenantId = c.get("tenantId");
  const [settings, checks, sheetButton] = await Promise.all([
    getGroupSheetSettings(c.env, tenantId),
    listFlightChecks(c.get("db"), tenantId).catch(() => []),
    sheetButtonInfo(c.env, tenantId),
  ]);
  return c.json({ settings, serviceAccountEmail: serviceAccountEmail(c.env), flightApiConfigured: !!c.env.AERODATABOX_API_KEY, checks, sheetButton });
});

flightSourcesAdminRoutes.put("/group-sheet", zValidator("json", z.object({
  enabled:      z.boolean(),
  sheetUrl:     z.string().trim().max(1000),
  autoPublish:  z.boolean(),
  flightCheck:  z.boolean(),
  defaultSeats: z.number().int().min(0).max(999),
  infantFareMode:  z.enum(["free", "fixed", "percent"]).optional(),
  infantFareValue: z.number().min(0).max(1_000_000).optional(),
  infantFareByAirline: z.record(z.string().regex(/^[A-Z0-9]{2}$/, "Airline codes are 2 letters, e.g. IX"), z.number().int().min(0).max(1_000_000))
    .refine((m) => Object.keys(m).length <= 100, "At most 100 airlines").optional(),
})), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const body = c.req.valid("json");
  if (body.infantFareMode === "percent" && (body.infantFareValue ?? 0) > 100) return c.json({ error: "The infant fare can be at most 100% of the adult fare." }, 400);
  if (body.sheetUrl && !sheetRef(body.sheetUrl)) return c.json({ error: "Paste the Google Sheets link of the tab (https://docs.google.com/spreadsheets/d/…/edit?gid=…)." }, 400);
  const tenantId = c.get("tenantId");
  const saved = await getGroupSheetSettings(c.env, tenantId);
  await saveGroupSheetSettings(c.env, tenantId, { ...saved, ...body });
  await audit(c.get("db"), { tenantId, userId: c.get("userId"), action: "GROUP_SHEET_SETTINGS_SAVED", entity: "GroupSheetSettings", entityId: tenantId,
    before: { ...saved, lastSync: undefined }, after: body });
  return c.json({ ok: true });
});

// "Update website" button in the Google Sheet: a new key (shown once, inside the script) replaces the old one.
flightSourcesAdminRoutes.post("/group-sheet/button", async (c) => {
  fullAdminOnly(c.get("userRole"));
  const tenantId = c.get("tenantId");
  const r = await createSheetButtonKey(c.env, tenantId);
  await audit(c.get("db"), { tenantId, userId: c.get("userId"), action: "GROUP_SHEET_BUTTON_KEY_CREATED", entity: "GroupSheetSettings", entityId: tenantId, after: { createdAt: r.createdAt } });
  return c.json(r);
});
flightSourcesAdminRoutes.delete("/group-sheet/button", async (c) => {
  fullAdminOnly(c.get("userRole"));
  const tenantId = c.get("tenantId");
  await removeSheetButtonKey(c.env, tenantId);
  await audit(c.get("db"), { tenantId, userId: c.get("userId"), action: "GROUP_SHEET_BUTTON_KEY_REMOVED", entity: "GroupSheetSettings", entityId: tenantId });
  return c.json({ ok: true });
});

flightSourcesAdminRoutes.post("/group-sheet/sync", async (c) => {
  const result = await syncGroupSheet(c.env, c.get("db"), c.get("tenantId"));
  return c.json(result, result.ok ? 200 : 422);
});

flightSourcesAdminRoutes.post("/group-sheet/checks/:id", zValidator("json", z.object({ decision: z.enum(["accept", "keep"]), sameFlight: z.boolean().optional() })), async (c) => {
  try {
    const { decision, sameFlight } = c.req.valid("json");
    const r = await decideFlightCheck(c.env, c.get("db"), c.get("tenantId"), c.req.param("id"), decision, c.get("userId") ?? null, {}, { sameFlight });
    if (!r.ok) return c.json({ error: r.error }, r.status as 400);
    return c.json(r);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
});

// ── AKBAR SPLR FARES sheet (view-only, lib/akbar-special-sheet.ts, docs/akbar-special-sheet.md) ──

flightSourcesAdminRoutes.get("/akbar-special-sheet", async (c) => {
  const tenantId = c.get("tenantId");
  const [settings, counts] = await Promise.all([
    getAkbarSheetSettings(c.env, tenantId),
    akbarSpecialCounts(c.get("db"), tenantId).catch(() => ({ upcoming: 0, shown: 0 })),
  ]);
  return c.json({ settings, counts, serviceAccountEmail: serviceAccountEmail(c.env) });
});

flightSourcesAdminRoutes.put("/akbar-special-sheet", zValidator("json", z.object({ enabled: z.boolean(), sheetUrl: z.string().trim().max(1000) })), async (c) => {
  fullAdminOnly(c.get("userRole"));
  const body = c.req.valid("json");
  if (body.sheetUrl && !sheetRef(body.sheetUrl)) return c.json({ error: "Paste the Google Sheets link of the tab (https://docs.google.com/spreadsheets/d/…/edit?gid=…)." }, 400);
  const tenantId = c.get("tenantId");
  const group = await getGroupSheetSettings(c.env, tenantId);
  const a = body.sheetUrl ? sheetRef(body.sheetUrl) : null, g = group.sheetUrl ? sheetRef(group.sheetUrl) : null;
  if (a && g && a.spreadsheetId === g.spreadsheetId && a.gid === g.gid) {
    return c.json({ error: "That is the group fares tab. Zamra replaces the whole AKBAR SPLR FARES tab, so use a different sheet or tab." }, 400);
  }
  const saved = await getAkbarSheetSettings(c.env, tenantId);
  await saveAkbarSheetSettings(c.env, tenantId, { ...saved, ...body });
  await audit(c.get("db"), { tenantId, userId: c.get("userId"), action: "AKBAR_SPECIAL_SHEET_SETTINGS_SAVED", entity: "AkbarSpecialSheetSettings", entityId: tenantId,
    before: { enabled: saved.enabled, sheetUrl: saved.sheetUrl }, after: body });
  return c.json({ ok: true });
});

flightSourcesAdminRoutes.post("/akbar-special-sheet/sync", async (c) => {
  const force = (await c.req.json().catch(() => ({})) as { force?: unknown }).force === true;   // replace a tab holding other data
  if (force) fullAdminOnly(c.get("userRole"));
  const result = await writeAkbarSpecialSheet(c.env, c.get("db"), c.get("tenantId"), { force });
  return c.json(result, result.ok ? 200 : 422);
});

flightSourcesAdminRoutes.post("/manual/sync", async (c) => {
  const result = await syncManualFaresSheet(c.env, c.get("db"), c.get("tenantId"));
  return c.json(result, result.ok ? 200 : 422);
});

// ── Manual fares table ───────────────────────────────────────────────────────

flightSourcesAdminRoutes.get("/manual/fares", async (c) => {
  const q = (k: string) => c.req.query(k)?.trim() || undefined;
  const from = q("from") ?? new Date().toISOString().slice(0, 10);
  const conditions = [eq(manualFares.tenantId, c.get("tenantId")), gte(manualFares.travelDate, from)];
  const to = q("to");
  if (to) conditions.push(lte(manualFares.travelDate, to));
  if (q("origin")) conditions.push(eq(manualFares.origin, q("origin")!.toUpperCase()));
  if (q("destination")) conditions.push(eq(manualFares.destination, q("destination")!.toUpperCase()));
  if (q("source") === "ADMIN" || q("source") === "SHEET" || q("source") === "GROUP_SHEET") conditions.push(eq(manualFares.source, q("source")!));
  if (q("group") === "1" || q("group") === "0") conditions.push(eq(manualFares.isGroupFare, q("group") === "1"));
  const rows = await c.get("db").select().from(manualFares).where(and(...conditions))
    .orderBy(asc(manualFares.travelDate), asc(manualFares.origin), asc(manualFares.destination), asc(manualFares.departureTime))
    .limit(500);
  // Group fares: seats held by unpaid checkouts, sold and oversold.
  const groupIds = rows.filter((r) => r.isGroupFare).map((r) => r.id);
  const stats = await groupSeatStats(c.get("db"), c.get("tenantId"), groupIds).catch((err) => { console.error("[manual-fares] seat stats", err); return {} as Record<string, never>; });
  const sheetState = await groupSheetStatus(c.get("db"), c.get("tenantId"), rows.filter((r) => r.source === "GROUP_SHEET").map((r) => r.id)).catch(() => ({} as Record<string, never>));
  return c.json({ fares: rows.map((r) => (r.isGroupFare ? { ...r, seats: stats[r.id] ?? { held: 0, sold: 0, oversold: 0 }, ...(sheetState[r.id] ? { sheet: sheetState[r.id] } : {}) } : r)) });
});

// The Admin form sends the same fields as the sheet columns.
const fareBody = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const fieldReader = (body: z.infer<typeof fareBody>) => (col: string) => {
  const v = body[col];
  return v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v);
};

// Manual fare + group fare fields from the Admin form. Group fares are Admin-only (never the sheet).
function readFare(body: z.infer<typeof fareBody>) {
  const get = fieldReader(body);
  const fare = validateManualFare(get as never);
  if (typeof fare === "string") return fare;
  const group = validateGroupFareFields(get);
  if (typeof group === "string") return group;
  return { ...fare, ...group };
}

const auditFare = (c: { get: (k: any) => any }, action: string, entityId: string, before: unknown, after: unknown) =>
  audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action, entity: "ManualFare", entityId, before, after });

flightSourcesAdminRoutes.post("/manual/fares", zValidator("json", fareBody), async (c) => {
  const fare = readFare(c.req.valid("json"));
  if (typeof fare === "string") return c.json({ error: fare }, 400);
  const [row] = await c.get("db").insert(manualFares).values({ ...fare, tenantId: c.get("tenantId") }).returning();
  await auditFare(c, "MANUAL_FARE_CREATED", row.id, null, row);
  return c.json({ fare: row }, 201);
});

flightSourcesAdminRoutes.put("/manual/fares/:id", zValidator("json", fareBody), async (c) => {
  const body = c.req.valid("json");
  const fare = readFare(body);
  if (typeof fare === "string") return c.json({ error: fare }, 400);
  const db = c.get("db"), tenantId = c.get("tenantId"), id = c.req.param("id");
  const [before] = await db.select().from(manualFares).where(and(eq(manualFares.id, id), eq(manualFares.tenantId, tenantId))).limit(1);
  if (!before) return c.json({ error: "Fare not found" }, 404);
  // Group fares from the group fares sheet: the sheet owns price, flight, times, seats, baggage and the deadline;
  // Admin sets only how the fare is sold on the website.
  if (before.source === "GROUP_SHEET") {
    const [row] = await db.update(manualFares).set({
      isPublished: fare.isPublished, isActive: fare.isActive, title: fare.title, description: fare.description,
      minPax: fare.minPax, maxPax: fare.maxPax, childFare: fare.childFare,   // infant price: sheet column or the sheet setting
      isRefundable: fare.isRefundable, notes: fare.notes, cabinClass: fare.cabinClass, updatedAt: new Date(),
    }).where(and(eq(manualFares.id, id), eq(manualFares.tenantId, tenantId))).returning();
    if (!row) return c.json({ error: "Fare not found" }, 404);
    await auditFare(c, "MANUAL_FARE_UPDATED", id, before, row);
    return c.json({ fare: row, note: "Price, flight, times, seats, baggage and the booking deadline come from the group fares sheet." });
  }
  if (fare.isGroupFare && before.source !== "ADMIN") return c.json({ error: "Fares from the Google Sheet can't be group fares (the sheet sync replaces them every hour). Add the group fare in Admin instead." }, 400);
  if (before.isGroupFare && !fare.isGroupFare && await groupFareHasBookings(db, tenantId, id)) {
    return c.json({ error: "This group fare has bookings, so it stays a group fare. Unpublish or deactivate it instead." }, 409);
  }
  const { source: _source, seatsAvailable, ...changes } = fare;
  // Group fares: seats are changed by the difference from what the form showed (seats_seen), so a
  // checkout that took seats meanwhile is never undone by this save.
  const seen = Number(body.seats_seen);
  const seats = before.isGroupFare && fare.isGroupFare && body.seats_seen != null && body.seats_seen !== "" && Number.isInteger(seen)
    ? sql`max(${manualFares.seatsAvailable} + ${(seatsAvailable ?? 0) - seen}, 0)`
    : seatsAvailable;
  const [row] = await db.update(manualFares).set({ ...changes, seatsAvailable: seats as number, updatedAt: new Date() })
    .where(and(eq(manualFares.id, id), eq(manualFares.tenantId, tenantId))).returning();
  if (!row) return c.json({ error: "Fare not found" }, 404);
  await auditFare(c, "MANUAL_FARE_UPDATED", id, before, row);
  return c.json({ fare: row });
});

// Publish / unpublish many group fares at once (e.g. everything imported from the group fares sheet).
// Only group fares are changed; seats, prices and bookings are not touched. One audit entry per call.
flightSourcesAdminRoutes.post("/manual/fares/bulk", zValidator("json", z.object({
  ids:    z.array(z.string().regex(/^[0-9a-f-]{36}$/i)).min(1).max(500),
  action: z.enum(["publish", "unpublish"]),
})), async (c) => {
  const { ids, action } = c.req.valid("json");
  const db = c.get("db"), tenantId = c.get("tenantId");
  const rows = await db.update(manualFares).set({ isPublished: action === "publish", updatedAt: new Date() })
    .where(and(eq(manualFares.tenantId, tenantId), eq(manualFares.isGroupFare, true), inArray(manualFares.id, [...new Set(ids)])))
    .returning({ id: manualFares.id });
  await audit(db, { tenantId, userId: c.get("userId"), action: action === "publish" ? "GROUP_FARES_PUBLISHED" : "GROUP_FARES_UNPUBLISHED",
    entity: "ManualFare", entityId: null, after: { count: rows.length, ids: rows.map((r) => r.id) } });
  return c.json({ updated: rows.length });
});

flightSourcesAdminRoutes.delete("/manual/fares/:id", async (c) => {
  const db = c.get("db"), tenantId = c.get("tenantId"), id = c.req.param("id");
  const [before] = await db.select().from(manualFares).where(and(eq(manualFares.id, id), eq(manualFares.tenantId, tenantId))).limit(1);
  if (!before) return c.json({ error: "Fare not found" }, 404);
  // Keeps the booking records of a group fare complete.
  if (before.isGroupFare && await groupFareHasBookings(db, tenantId, id)) {
    return c.json({ error: "This group fare has bookings and can't be deleted. Deactivate it instead (it then disappears from the website)." }, 409);
  }
  const [row] = await db.delete(manualFares)
    .where(and(eq(manualFares.id, id), eq(manualFares.tenantId, tenantId))).returning({ id: manualFares.id });
  if (!row) return c.json({ error: "Fare not found" }, 404);
  await auditFare(c, "MANUAL_FARE_DELETED", id, before, null);
  return c.json({ ok: true });
});

// ── Group fare booking requests (lib/group-requests.ts) ─────────────────────────────────────────

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
flightSourcesAdminRoutes.get("/group-requests", async (c) => {
  const q = c.req.query();
  const opt = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const out = await listGroupRequests(c.get("db"), c.get("tenantId"), {
    status: q.status && (q.status === "ALL" || q.status === "OPEN" || (GROUP_REQUEST_STATUS_KEYS as string[]).includes(q.status)) ? q.status : undefined,
    q: (q.q ?? "").slice(0, 80), from: opt(q.from), to: opt(q.to), travelFrom: opt(q.travelFrom), travelTo: opt(q.travelTo),
    page: Number(q.page) || 1,
  });
  return c.json({ ...out, statuses: GROUP_REQUEST_STATUSES });
});

flightSourcesAdminRoutes.get("/group-requests/:id", async (c) => {
  const r = await getGroupRequest(c.get("db"), c.get("tenantId"), c.req.param("id"));
  return r ? c.json(r) : c.json({ error: "Request not found" }, 404);
});

flightSourcesAdminRoutes.patch("/group-requests/:id", zValidator("json", z.object({
  status:     z.enum(GROUP_REQUEST_STATUS_KEYS).optional(),
  followUpAt: day.nullable().optional(),
  note:       z.string().max(2000).optional(),
  kind:       z.enum(NOTE_KINDS).optional(),
})), async (c) => {
  const tenantId = c.get("tenantId");
  const body = c.req.valid("json");
  const r = await updateGroupRequest(c.get("db"), tenantId, c.req.param("id"), c.get("userId") ?? null, body);
  if (!r) return c.json({ error: "Request not found" }, 404);
  if (r.changed) await audit(c.get("db"), { tenantId, userId: c.get("userId"), action: "GROUP_REQUEST_UPDATED", entity: "GroupRequest", entityId: r.before.id,
    before: { status: r.before.status, followUpAt: r.before.followUpAt }, after: { status: r.after.status, followUpAt: r.after.followUpAt, note: body.note ? body.note.slice(0, 200) : undefined } });
  return c.json(await getGroupRequest(c.get("db"), tenantId, c.req.param("id")));
});
