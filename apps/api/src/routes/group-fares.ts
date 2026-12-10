// Group fares on the customer website (public, no login). See lib/group-fares.ts.
//
//   GET /api/group-fares/status   { enabled, count }        — for the website menu
//   GET /api/group-fares          { enabled, fares[] }      — published group fares on sale
//   GET /api/group-fares/match?origin=&destination=&date=&adults=&children=&infants=[&airline=&flightNumber=]
//                                 — group fares for a flight search (shown next to live fares)
//   GET /api/group-fares/:id?adults=&children=&infants=     — one fare + the price for that party
//   POST /api/group-fares/:id/request {adults, children, infants, browserKey}
//                                 — booking page opened: { requestOnly } and, for sheet fares, the saved request
//   POST /api/group-fares/requests/:id/submit {name, phone, email?, browserKey}
//                                 — REQUEST FOR BOOKING: the same request becomes SUBMITTED, staff WhatsApp alert
//
// Prices are worked out on every request from the fare as it is now in Admin (no caching), with
// the same markup the checkout charges. Inactive, unpublished, sale-ended or departed fares are
// "not available" here and are refused at checkout. Internal notes are never returned.

import { Hono } from "hono";
import { and, asc, eq, gt, gte, isNull, or, type SQL } from "drizzle-orm";
import { manualFares } from "@zamrabooking/db/schema";
import type { Env, Variables } from "../types.js";
import { getManualSettings, manualFareToNormalized, inrConverter } from "../lib/flight-sources.js";
import { groupFareOnSale, groupFarePaxProblem } from "../lib/group-fares.js";
import { customerPrice } from "./book.js";
import { optionalCustomerId } from "../lib/optional-customer.js";
import { sheetButtonSync } from "../lib/group-sheet.js";
import { audit } from "../lib/agent-program.js";
import { isRequestOnlyFare, openGroupRequest, publicRequest, submitGroupRequest } from "../lib/group-requests.js";

export const groupFareRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

type Row = typeof manualFares.$inferSelect;
const NO_STORE = { "Cache-Control": "no-store" };

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

async function onSaleRows(c: { get: (k: "db") => Variables["db"] }, tenantId: string, id?: string, extra: SQL[] = []): Promise<Row[]> {
  const rows = await c.get("db").select().from(manualFares).where(and(
    eq(manualFares.tenantId, tenantId),
    ...(id ? [eq(manualFares.id, id)] : []),
    eq(manualFares.isGroupFare, true),
    eq(manualFares.isPublished, true),
    eq(manualFares.isActive, true),
    gte(manualFares.travelDate, todayIst()),
    or(isNull(manualFares.saleEndsAt), gt(manualFares.saleEndsAt, new Date())),
    ...extra,
  )).orderBy(asc(manualFares.travelDate), asc(manualFares.departureTime)).limit(id ? 1 : 200);
  return rows.filter((r) => groupFareOnSale(r));
}

function publicFare(row: Row) {
  return {
    id: row.id, title: row.title ?? `${row.origin} → ${row.destination}`, description: row.description,
    origin: row.origin, destination: row.destination, travelDate: row.travelDate,
    departureTime: row.departureTime, arrivalTime: row.arrivalTime, arrivalDayOffset: row.arrivalDayOffset,
    airline: row.airline, airlineName: row.airlineName || row.airline, flightNumber: row.flightNumber,
    stops: row.stops, cabinClass: row.cabinClass,
    baggage: { checked: row.checkedBaggage || "As per airline", cabin: row.cabinBaggage || "As per airline" },
    isRefundable: row.isRefundable,
    seatsLeft: Math.max(0, row.seatsAvailable), seatsTotal: row.seatsTotal,
    requestOnly: isRequestOnlyFare(row),   // sheet fares: booking request, staff collect payment (lib/group-requests.ts)
    minPax: row.minPax, maxPax: row.maxPax,
    saleEndsAt: row.saleEndsAt ? new Date(row.saleEndsAt).toISOString() : null,
  };
}

// The price the checkout would charge this party (supplier amount + company markup), in INR.
async function priceFor(c: { get: (k: "db") => Variables["db"]; env: Env }, tenantId: string, row: Row, pax: { adults: number; children: number; infants: number }) {
  const fare = manualFareToNormalized(row, pax, await inrConverter(c.env, tenantId));
  if (!fare) return null;
  const total = await customerPrice(c.get("db"), tenantId, fare.totalFare, { origin: fare.origin, destination: fare.destination, supplier: "MANUAL", airline: fare.airline, cabinClass: fare.cabinClass }, null, { pax });
  return { total, currency: "INR" as const, fare };
}

groupFareRoutes.get("/status", async (c) => {
  const tenantId = c.get("tenantId");
  const settings = await getManualSettings(c.env, tenantId);
  if (!settings.groupFares) return c.json({ enabled: false, count: 0 }, 200, NO_STORE);
  const rows = await onSaleRows(c, tenantId).catch(() => []);
  return c.json({ enabled: true, count: rows.filter((r) => r.seatsAvailable > 0).length }, 200, NO_STORE);
});

groupFareRoutes.get("/", async (c) => {
  const tenantId = c.get("tenantId");
  const settings = await getManualSettings(c.env, tenantId);
  if (!settings.groupFares) return c.json({ enabled: false, fares: [] }, 200, NO_STORE);
  const rows = await onSaleRows(c, tenantId);
  const fares = await Promise.all(rows.map(async (row) => {
    const from = Math.max(1, row.minPax);
    const priced = await priceFor(c, tenantId, row, { adults: 1, children: 0, infants: 0 });
    return priced ? { ...publicFare(row), pricePerAdult: priced.total, currency: priced.currency, soldOut: row.seatsAvailable < from } : null;
  }));
  return c.json({ enabled: true, fares: fares.filter((f) => f !== null) }, 200, NO_STORE);
});

const count = (v: string | undefined, fallback: number, max: number) => {
  const n = Number(v);
  return v == null || v === "" || !Number.isInteger(n) || n < 0 ? fallback : Math.min(n, max);
};

// What the booking page needs for this fare and party (it re-prices on the server at checkout).
function bookLink(row: Row, fare: NonNullable<Awaited<ReturnType<typeof priceFor>>>["fare"]) {
  return {
    fareId: row.id, supplier: "MANUAL", airline: fare.airlineName, fn: fare.flightNumber,
    from: fare.origin, to: fare.destination, dep: fare.departureTime, arr: fare.arrivalTime,
    dur: fare.duration, stops: fare.stops, bag: fare.baggage.checked, cab: fare.baggage.cabin,
    ref: fare.isRefundable, cls: fare.cabinClass, fl: "Group fare",
  };
}

const code = (v: string | undefined) => (v ?? "").trim().toUpperCase().replace(/\s+/g, "");

// Flight search → matching group fares (origin, destination, travel date; airline and flight
// number too when given). Only fares on sale with enough seats for the party; a party below the
// fare's minimum is returned with the reason so the page can say so. Never cached.
groupFareRoutes.get("/match", async (c) => {
  const tenantId = c.get("tenantId");
  const origin = code(c.req.query("origin")), destination = code(c.req.query("destination")), date = c.req.query("date") ?? "";
  if (!/^[A-Z]{3}$/.test(origin) || !/^[A-Z]{3}$/.test(destination) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: "origin, destination (airport codes) and date (YYYY-MM-DD) are required" }, 400, NO_STORE);
  }
  const settings = await getManualSettings(c.env, tenantId);
  if (!settings.groupFares) return c.json({ enabled: false, fares: [] }, 200, NO_STORE);
  const pax = { adults: Math.max(1, count(c.req.query("adults"), 1, 9)), children: count(c.req.query("children"), 0, 6), infants: count(c.req.query("infants"), 0, 4) };
  const airline = code(c.req.query("airline")), flightNumber = code(c.req.query("flightNumber"));
  const rows = (await onSaleRows(c, tenantId, undefined, [
    eq(manualFares.origin, origin), eq(manualFares.destination, destination), eq(manualFares.travelDate, date),
    ...(airline ? [eq(manualFares.airline, airline)] : []),
  ])).filter((r) => !flightNumber || code(r.flightNumber) === flightNumber);
  const seats = pax.adults + pax.children;
  const fares = await Promise.all(rows.map(async (row) => {
    // Sold out, or not enough seats for this party: hidden.
    if (row.seatsAvailable < Math.max(1, row.minPax) || row.seatsAvailable < seats) return null;
    const priced = await priceFor(c, tenantId, row, pax);
    const perAdult = await priceFor(c, tenantId, row, { adults: 1, children: 0, infants: 0 });
    if (!priced) return null;
    return {
      ...publicFare(row), pricePerAdult: perAdult?.total ?? null, currency: "INR",
      quote: { pax, total: priced.total, currency: "INR", problem: groupFarePaxProblem(row, pax), book: bookLink(row, priced.fare) },
    };
  }));
  return c.json({ enabled: true, fares: fares.filter((f) => f !== null) }, 200, NO_STORE);
});

groupFareRoutes.get("/:id", async (c) => {
  const tenantId = c.get("tenantId");
  const id = c.req.param("id");
  const unavailable = () => c.json({ errorCode: "GROUP_FARE_UNAVAILABLE", error: "This group fare is no longer available." }, 404, NO_STORE);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return unavailable();
  const settings = await getManualSettings(c.env, tenantId);
  if (!settings.groupFares) return unavailable();
  const [row] = await onSaleRows(c, tenantId, id);
  if (!row) return unavailable();
  const pax = { adults: Math.max(1, count(c.req.query("adults"), Math.max(1, row.minPax), 9)), children: count(c.req.query("children"), 0, 6), infants: count(c.req.query("infants"), 0, 4) };
  const priced = await priceFor(c, tenantId, row, pax);
  if (!priced) return unavailable();
  const perAdult = await priceFor(c, tenantId, row, { adults: 1, children: 0, infants: 0 });
  return c.json({
    fare: { ...publicFare(row), pricePerAdult: perAdult?.total ?? null, currency: "INR" },
    quote: {
      pax, total: priced.total, currency: priced.currency,
      problem: groupFarePaxProblem(row, pax),
      book: bookLink(row, priced.fare),
    },
  }, 200, NO_STORE);
});

// ── Booking requests (sheet group fares: no online payment, lib/group-requests.ts) ──────────────

const BROWSER_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const browserKeyOf = (v: unknown) => (typeof v === "string" && BROWSER_KEY.test(v) ? v : null);

groupFareRoutes.post("/:id/request", async (c) => {
  const tenantId = c.get("tenantId");
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ requestOnly: false }, 200, NO_STORE);
  const [any] = await c.get("db").select().from(manualFares).where(and(eq(manualFares.tenantId, tenantId), eq(manualFares.id, id))).limit(1);
  if (!any || !isRequestOnlyFare(any)) return c.json({ requestOnly: false }, 200, NO_STORE);   // other fares: normal checkout
  const settings = await getManualSettings(c.env, tenantId);
  const [row] = settings.groupFares ? await onSaleRows(c, tenantId, id) : [];
  if (!row) return c.json({ requestOnly: true, errorCode: "GROUP_FARE_UNAVAILABLE", error: "This group fare is no longer available." }, 404, NO_STORE);
  const num = (v: unknown, fallback: number, max: number) => count(v == null ? undefined : String(v), fallback, max);
  const pax = { adults: Math.max(1, num(body.adults, 1, 9)), children: num(body.children, 0, 6), infants: num(body.infants, 0, 4) };
  const userId = await optionalCustomerId(c);
  const browserKey = browserKeyOf(body.browserKey);
  if (!userId && !browserKey) return c.json({ requestOnly: true, error: "Please reload the page." }, 400, NO_STORE);   // a guest's page always sends its key
  const priced = await priceFor(c, tenantId, row, pax);
  const request = await openGroupRequest(c.get("db"), tenantId, row, { userId, browserKey, pax, fareTotal: priced?.total ?? null });
  return c.json({ requestOnly: true, request: publicRequest(request), problem: groupFarePaxProblem(row, pax) }, 200, NO_STORE);
});

groupFareRoutes.post("/requests/:id/submit", async (c) => {
  const tenantId = c.get("tenantId");
  const id = c.req.param("id");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: "We couldn't find this request." }, 404, NO_STORE);
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const r = await submitGroupRequest(c.env, c.get("db"), tenantId, id, {
    userId: await optionalCustomerId(c), browserKey: browserKeyOf(body.browserKey), name: body.name, phone: body.phone, email: body.email,
  });
  if (!r.ok) return c.json({ error: r.error }, r.status, NO_STORE);
  return c.json({ ok: true, request: publicRequest(r.request), alreadySubmitted: r.alreadySubmitted }, 200, NO_STORE);
});

// POST /api/group-fares/sheet-sync  { key }  — the "ZamraBooking → Update website now" menu in the group fares
// Google Sheet (Apps Script from Admin → Manual fares → Group fares sheet). Reads the sheet now, like Admin's Sync now.
groupFareRoutes.post("/sheet-sync", async (c) => {
  const body = await c.req.json().catch(() => null) as { key?: unknown } | null;
  const key = typeof body?.key === "string" ? body.key.trim() : "";
  const tenantId = c.get("tenantId");
  const r = await sheetButtonSync(c.env, c.get("db"), tenantId, key);
  if (r.result && r.status !== 401) {
    c.executionCtx.waitUntil(audit(c.get("db"), { tenantId, userId: null, action: "GROUP_SHEET_SYNCED_FROM_SHEET", entity: "GroupSheetSettings", entityId: tenantId,
      after: { ok: r.result.ok, imported: r.result.imported, at: r.result.at } }).catch(() => {}));
  }
  return c.json({ ok: r.ok, message: r.message }, r.status);
});
