// Admin → Analytics (Phase 1 customer search tracking, docs/search-analytics.md).
//
// Access: full admins, and STAFF with the "Customer analytics" section (admin-access.ts).
// Customer details (name / email / phone) — on screen and in CSV — only for full admins, or staff who
// also have the Bookings section. The search-tracking switch can be changed by full admins only.
// Every CSV export is written to the audit log.
//
// GET /api/admin/analytics/settings              { searchTracking }
// PUT /api/admin/analytics/settings              { searchTracking: boolean }         full admins
// GET /api/admin/analytics/overview              KPIs + website bookings (+ active fare alerts)
// GET /api/admin/analytics/trend?interval=day|week|month
// GET /api/admin/analytics/sectors               ?format=csv
// GET /api/admin/analytics/airports              ?format=csv&list=departures|destinations
// GET /api/admin/analytics/dates                 ?format=csv&list=dates|lead-time
// GET /api/admin/analytics/searches              ?status&origin&destination&page  ?format=csv
// GET /api/admin/analytics/abandoned-checkouts   ?page  ?format=csv
// GET /api/admin/analytics/revenue               ?interval  ?format=csv&list=period|sector
// GET /api/admin/analytics/fare-alerts           ?origin&destination  ?format=csv
// GET /api/admin/analytics/fare-history          ?origin&destination&date&currency  ?format=csv   (one route + travel date)
// GET /api/admin/analytics/fare-history/routes   routes + travel dates with history seen in the period
// GET /api/admin/analytics/notifications         ?channel=whatsapp|email&status&category&page  ?format=csv
// GET /api/admin/analytics/referrals             ?format=csv&list=referrers|referrals
// GET /api/admin/analytics/sign-ins              ?page  ?format=csv   (website "enter with mobile number")
// Common filters: from, to (YYYY-MM-DD, India time, ≤ 366 days), device, country, audience=guest|customer.

import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { auditLogs, emailLogs, whatsappLogs } from "@zamrabooking/db/schema";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import type { FareAlert } from "../../lib/fare-insights.js";
import { REFERRAL_REWARD, referralReport } from "../../lib/referral.js";
import { fareHistoryRoutes, readFareHistory } from "../../lib/fare-history.js";
import { listEntries } from "../../lib/site-entries.js";
import type { Env, Variables } from "../../types.js";
import { loadAdminUser } from "../../lib/admin-access.js";
import { getAnalyticsSettings, istDay, saveAnalyticsSettings } from "../../lib/search-analytics.js";
import {
  MAX_EXPORT_ROWS, abandonedCheckouts, airports, overview, parseFilters, revenue, searchHistory, sectors, toCsv, travelDates, trend,
  type ReportFilters,
} from "../../lib/analytics-reports.js";

type C = Context<{ Bindings: Env; Variables: Variables }>;
export const analyticsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const FULL_ADMINS = ["SUPER_ADMIN", "TENANT_ADMIN"];

/** Whether this admin may see customer names, emails and phone numbers. */
export async function canSeeCustomers(c: C): Promise<boolean> {
  const role = c.get("userRole") ?? "";
  if (FULL_ADMINS.includes(role)) return true;
  const userId = c.get("userId");
  if (role !== "STAFF" || !userId) return false;
  const u = await loadAdminUser(c.env, c.get("db"), userId);
  return !!u && u.isActive && u.permissions.includes("analytics") && u.permissions.includes("bookings");
}

function filters(c: C): ReportFilters {
  const f = parseFilters(c.get("tenantId"), c.req.query(), istDay());
  if (typeof f === "string") throw new HTTPException(400, { message: f });
  return f;
}
const interval = (c: C) => (["week", "month"].includes(c.req.query("interval") ?? "") ? c.req.query("interval") as "week" | "month" : "day");
const wantsCsv = (c: C) => c.req.query("format") === "csv";

async function csv(c: C, report: string, f: ReportFilters, columns: { key: string; label: string }[], rows: Record<string, unknown>[], customers: boolean) {
  const body = toCsv(columns, rows);
  await c.get("db").insert(auditLogs).values({
    tenantId: f.tenantId, userId: c.get("userId") ?? null, action: "ANALYTICS_EXPORT", entity: "Analytics", entityId: report,
    metadata: { report, from: f.from, to: f.to, device: f.device ?? null, country: f.country ?? null, audience: f.audience ?? null, rows: rows.length, includesCustomerDetails: customers },
  }).catch((err: unknown) => console.error("[analytics] audit", err));
  const name = `zamra-${report}-${f.from}-to-${f.to}.csv`;
  return c.body(body, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" });
}

analyticsAdminRoutes.get("/settings", async (c) => c.json(await getAnalyticsSettings(c.env, c.get("tenantId"))));

analyticsAdminRoutes.put("/settings", async (c) => {
  if (!FULL_ADMINS.includes(c.get("userRole") ?? "")) throw new HTTPException(403, { message: "Only admins can switch search tracking on or off." });
  const parsed = z.object({ searchTracking: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HTTPException(400, { message: "searchTracking must be true or false" });
  const saved = await saveAnalyticsSettings(c.env, c.get("tenantId"), parsed.data.searchTracking, c.get("userId") ?? null);
  await c.get("db").insert(auditLogs).values({
    tenantId: c.get("tenantId"), userId: c.get("userId") ?? null, action: "ANALYTICS_SETTINGS_UPDATED", entity: "Analytics", entityId: "search-tracking",
    after: saved,
  }).catch((err: unknown) => console.error("[analytics] audit", err));
  return c.json(saved);
});

analyticsAdminRoutes.get("/overview", async (c) => {
  const f = filters(c);
  const [data, settings, alerts] = await Promise.all([overview(c.get("db") as never, f), getAnalyticsSettings(c.env, f.tenantId), activeFareAlerts(c.env, f.tenantId)]);
  return c.json({ filters: f, searchTracking: settings.searchTracking, ...data, activeFareAlerts: alerts });
});

// Fare alerts live in KV (lib/fare-insights.ts); read-only count, capped.
async function activeFareAlerts(env: Env, tenantId: string) {
  try {
    const page = await env.FARE_CACHE_KV.list({ prefix: `falert:${tenantId}:`, limit: 1000 });
    return { count: page.keys.length, capped: !page.list_complete };
  } catch {
    return null;
  }
}

analyticsAdminRoutes.get("/trend", async (c) => {
  const f = filters(c);
  return c.json({ filters: f, interval: interval(c), rows: await trend(c.get("db") as never, f, interval(c)) });
});

analyticsAdminRoutes.get("/sectors", async (c) => {
  const f = filters(c);
  const rows = await sectors(c.get("db") as never, f);
  if (!wantsCsv(c)) return c.json({ filters: f, rows });
  return csv(c, "sectors", f, [
    { key: "origin", label: "From" }, { key: "destination", label: "To" }, { key: "searches", label: "Searches" },
    { key: "searchers", label: "Unique searchers" }, { key: "fareSelected", label: "Fares selected" },
    { key: "bookingsCreated", label: "Bookings created" }, { key: "paidBookings", label: "Paid bookings (from searches)" },
    { key: "conversionPct", label: "Conversion %" }, { key: "abandoned", label: "Abandoned searches" },
    { key: "noAvailability", label: "No availability" }, { key: "revenueInr", label: "Revenue INR" }, { key: "revenueAed", label: "Revenue AED" },
    { key: "avgLowestInr", label: "Avg lowest fare INR" }, { key: "websitePaidBookings", label: "All paid website bookings" },
  ], rows.map((r) => ({ ...r, revenueInr: r.revenue.INR ?? 0, revenueAed: r.revenue.AED ?? 0 })), false);
});

analyticsAdminRoutes.get("/airports", async (c) => {
  const f = filters(c);
  const data = await airports(c.get("db") as never, f);
  if (!wantsCsv(c)) return c.json({ filters: f, ...data });
  const list = c.req.query("list") === "destinations" ? "destinations" : "departures";
  return csv(c, `airports-${list}`, f, [
    { key: "airport", label: list === "destinations" ? "Destination" : "Departure airport" }, { key: "searches", label: "Searches" },
    { key: "searchers", label: "Unique searchers" }, { key: "paidBookings", label: "Paid bookings" },
  ], data[list], false);
});

analyticsAdminRoutes.get("/dates", async (c) => {
  const f = filters(c);
  const data = await travelDates(c.get("db") as never, f);
  if (!wantsCsv(c)) return c.json({ filters: f, ...data });
  if (c.req.query("list") === "lead-time") {
    return csv(c, "lead-time", f, [{ key: "bucket", label: "Searched ahead" }, { key: "searches", label: "Searches" }, { key: "paidBookings", label: "Paid bookings" }], data.leadTime, false);
  }
  return csv(c, "travel-dates", f, [
    { key: "departureDate", label: "Departure date" }, { key: "searches", label: "Searches" }, { key: "searchers", label: "Unique searchers" },
    { key: "paidBookings", label: "Paid bookings" }, { key: "avgLowestInr", label: "Avg lowest fare INR" },
  ], data.dates, false);
});

const pageOf = (c: C) => Math.max(1, Math.min(10_000, Number.parseInt(c.req.query("page") ?? "1", 10) || 1));

analyticsAdminRoutes.get("/searches", async (c) => {
  const f = filters(c);
  const customers = await canSeeCustomers(c);
  const opts = { status: c.req.query("status"), origin: c.req.query("origin")?.toUpperCase(), destination: c.req.query("destination")?.toUpperCase(), customers };
  if (!wantsCsv(c)) return c.json({ filters: f, customerDetails: customers, page: pageOf(c), ...(await searchHistory(c.get("db") as never, f, { ...opts, page: pageOf(c) })) });
  const { rows } = await searchHistory(c.get("db") as never, f, { ...opts, page: 1, limit: MAX_EXPORT_ROWS });
  return csv(c, "search-history", f, [
    { key: "first_seen_at", label: "Searched at" }, { key: "last_seen_at", label: "Last seen" }, { key: "repeat_count", label: "Times repeated" },
    { key: "trip_type", label: "Trip" }, { key: "origin", label: "From" }, { key: "destination", label: "To" },
    { key: "departure_date", label: "Departure" }, { key: "return_date", label: "Return" }, { key: "adults", label: "Adults" },
    { key: "children", label: "Children" }, { key: "infants", label: "Infants" }, { key: "cabin_class", label: "Cabin" },
    { key: "fare_type", label: "Fare type" }, { key: "result_count", label: "Results" }, { key: "lowest_fare", label: "Lowest fare (per adult)" },
    { key: "currency", label: "Currency" }, { key: "status", label: "Status" }, { key: "booking_id", label: "Booking" },
    { key: "device", label: "Device" }, { key: "country", label: "Country" }, { key: "signed_in", label: "Signed in" }, { key: "visitor", label: "Visitor" },
    ...(customers ? [{ key: "customer_name", label: "Customer" }, { key: "customer_email", label: "Email" }, { key: "customer_phone", label: "Phone" }] : []),
  ], rows, customers);
});

analyticsAdminRoutes.get("/abandoned-checkouts", async (c) => {
  const f = filters(c);
  const customers = await canSeeCustomers(c);
  if (!wantsCsv(c)) return c.json({ filters: f, customerDetails: customers, page: pageOf(c), ...(await abandonedCheckouts(c.get("db") as never, f, { customers, page: pageOf(c) }) as object) });
  const { rows } = await abandonedCheckouts(c.get("db") as never, f, { customers, page: 1, limit: MAX_EXPORT_ROWS }) as { rows: Record<string, unknown>[] };
  return csv(c, "abandoned-checkouts", f, [
    { key: "created_at", label: "Created" }, { key: "booking_id", label: "Booking" }, { key: "status", label: "Status" },
    { key: "trip_type", label: "Trip" }, { key: "origin", label: "From" }, { key: "destination", label: "To" },
    { key: "departure_date", label: "Departure" }, { key: "adult_count", label: "Adults" }, { key: "child_count", label: "Children" },
    { key: "infant_count", label: "Infants" }, { key: "total_amount", label: "Amount" }, { key: "currency", label: "Currency" },
    { key: "supplier", label: "Supplier" }, { key: "signed_in", label: "Signed in" }, { key: "search_event_id", label: "Search" },
    ...(customers ? [{ key: "customer_name", label: "Customer" }, { key: "contact_email", label: "Email" }, { key: "contact_phone", label: "Phone" }] : []),
  ], rows, customers);
});

analyticsAdminRoutes.get("/revenue", async (c) => {
  const f = filters(c);
  const data = await revenue(c.get("db") as never, f, interval(c));
  if (!wantsCsv(c)) return c.json({ filters: f, interval: interval(c), ...data });
  if (c.req.query("list") === "sector") {
    return csv(c, "revenue-by-sector", f, [
      { key: "origin", label: "From" }, { key: "destination", label: "To" }, { key: "currency", label: "Currency" },
      { key: "paidBookings", label: "Paid bookings" }, { key: "revenue", label: "Revenue" },
    ], data.bySector, false);
  }
  return csv(c, `revenue-by-${interval(c)}`, f, [
    { key: "period", label: "Period" }, { key: "currency", label: "Currency" }, { key: "paidBookings", label: "Paid bookings" },
    { key: "revenue", label: "Revenue" }, { key: "markup", label: "Markup" }, { key: "cancelledAfterPayment", label: "Cancelled after payment" },
    { key: "refunded", label: "Refunded" },
  ], data.byPeriod, false);
});

// ── Fare alert subscribers, notification delivery, referral performance ─────────
//
// GET /api/admin/analytics/fare-alerts     ?origin&destination  ?format=csv     (alerts live in KV)
// GET /api/admin/analytics/notifications   ?channel=whatsapp|email&status&category&page  ?format=csv
// GET /api/admin/analytics/referrals       ?format=csv&list=referrers|referrals
// Contact details are masked unless canSeeCustomers().

const maskEmail = (e: string | null) => (e ? e.replace(/^(.)[^@]*(@.*)$/, "$1•••$2") : null);
const maskPhone = (p: string | null) => (p ? `•••${p.replace(/\D/g, "").slice(-4)}` : null);
const istOf = (t: number | string | Date) => istDay(new Date(t));

// Fare history (lib/fare-history.ts): lowest fare per adult seen each day for one route + travel date.
const historyQuery = z.object({
  origin: z.string().regex(/^[A-Za-z]{3}$/), destination: z.string().regex(/^[A-Za-z]{3}$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), currency: z.enum(["INR", "AED", "USD"]).default("INR"),
});

analyticsAdminRoutes.get("/fare-history/routes", async (c) => {
  const f = filters(c);
  return c.json({ filters: f, rows: await fareHistoryRoutes(c.get("db"), f.tenantId, f.from) });
});

analyticsAdminRoutes.get("/fare-history", async (c) => {
  const f = filters(c);
  const q = historyQuery.safeParse({ origin: c.req.query("origin"), destination: c.req.query("destination"), date: c.req.query("date"), currency: c.req.query("currency") ?? undefined });
  if (!q.success) throw new HTTPException(400, { message: "Give origin, destination (3 letters) and date (YYYY-MM-DD)" });
  const h = await readFareHistory(c.get("db"), f.tenantId, { origin: q.data.origin, destination: q.data.destination, travelDate: q.data.date, currency: q.data.currency });
  if (wantsCsv(c)) {
    return csv(c, `fare-history-${q.data.origin.toUpperCase()}-${q.data.destination.toUpperCase()}-${q.data.date}`, f, [
      { key: "day", label: "Date seen" }, { key: "price", label: "Lowest fare" }, { key: "last", label: "Latest fare that day" },
      { key: "change", label: "Change vs day before" }, { key: "samples", label: "Searches" },
    ], h.days as unknown as Record<string, unknown>[], false);
  }
  return c.json({ ...q.data, ...h });
});

analyticsAdminRoutes.get("/fare-alerts", async (c) => {
  const f = filters(c);
  const customers = await canSeeCustomers(c);
  const origin = c.req.query("origin")?.toUpperCase();
  const destination = c.req.query("destination")?.toUpperCase();
  const kv = c.env.FARE_CACHE_KV;
  const alerts: FareAlert[] = [];
  let cursor: string | undefined;
  let capped = false;
  do {
    const page = await kv.list({ prefix: `falert:${f.tenantId}:`, cursor, limit: 1000 });
    for (const { name } of page.keys) {
      const a = await kv.get(name, "json").catch(() => null) as FareAlert | null;
      if (a) alerts.push(a);
    }
    cursor = page.list_complete ? undefined : page.cursor;
    if (alerts.length >= MAX_EXPORT_ROWS) { capped = !page.list_complete; cursor = undefined; }
  } while (cursor);

  const inRange = alerts.filter((a) => {
    const d = istOf(a.createdAt);
    return d >= f.from && d <= f.to && (!origin || a.origin === origin) && (!destination || a.destination === destination);
  });
  const routes = new Map<string, { origin: string; destination: string; alerts: number; whatsapp: number; email: number; notified: number }>();
  for (const a of inRange) {
    const k = `${a.origin}-${a.destination}`;
    const r = routes.get(k) ?? { origin: a.origin, destination: a.destination, alerts: 0, whatsapp: 0, email: 0, notified: 0 };
    r.alerts++; if (a.phone) r.whatsapp++; if (a.email) r.email++; if (a.notifications > 0) r.notified++;
    routes.set(k, r);
  }
  // Fare drop view: the latest lowest fare seen for the route + date (fare_history), the customer the alert
  // belongs to (by mobile / email) and the latest fare-drop WhatsApp status.
  const drop = await fareDropDetails(c.get("db") as never, f.tenantId, inRange);
  const rows = inRange.sort((a, b) => b.createdAt - a.createdAt).map((a) => {
    const cur = drop.current.get(`${a.origin}-${a.destination}-${a.date}-${a.currency}`) ?? null;
    const prev = a.seenPrice ?? null;
    const who = (a.phone && drop.byPhone.get(a.phone)) || (a.email && drop.byEmail.get(a.email.toLowerCase())) || null;
    const wa = a.phone ? drop.whatsapp.get(a.phone) ?? null : null;
    return {
      id: a.id, createdAt: new Date(a.createdAt).toISOString(), origin: a.origin, destination: a.destination, travelDate: a.date, currency: a.currency,
      seenPrice: prev, targetPrice: a.targetPrice, lastNotifiedPrice: a.lastPrice, notifications: a.notifications,
      currentPrice: cur?.price ?? null, currentSeenOn: cur?.day ?? null,
      difference: prev !== null && cur ? Math.round(prev - cur.price) : null,
      customerId: who?.customerId ?? null, customerName: customers ? who?.name ?? null : null,
      notificationStatus: a.notifications > 0 ? (wa ? `WhatsApp ${wa.status.toLowerCase()}${wa.error ? ` (${wa.error.slice(0, 60)})` : ""}` : "Sent") : "Not sent yet",
      email: customers ? a.email : maskEmail(a.email), phone: customers ? a.phone : maskPhone(a.phone), push: Boolean(a.push),
    };
  });
  if (wantsCsv(c)) {
    return csv(c, "fare-alerts", f, [
      { key: "createdAt", label: "Created" }, { key: "origin", label: "From" }, { key: "destination", label: "To" }, { key: "travelDate", label: "Travel date" },
      { key: "currency", label: "Currency" }, { key: "seenPrice", label: "Price seen" }, { key: "targetPrice", label: "Target" },
      { key: "currentPrice", label: "Current fare" }, { key: "difference", label: "Fare difference" },
      { key: "lastNotifiedPrice", label: "Last price sent" }, { key: "notifications", label: "Messages sent" }, { key: "notificationStatus", label: "Notification status" },
      { key: "customerId", label: "Customer ID" }, { key: "customerName", label: "Customer" },
      { key: "email", label: "Email" }, { key: "phone", label: "WhatsApp" },
    ], rows, customers);
  }
  return c.json({
    filters: f, customers, capped,
    summary: {
      active: alerts.length, created: inRange.length,
      whatsapp: inRange.filter((a) => a.phone).length, email: inRange.filter((a) => a.email).length, push: inRange.filter((a) => a.push).length,
      notified: inRange.filter((a) => a.notifications > 0).length,
      droppedNow: rows.filter((r) => (r.difference ?? 0) > 0).length,
    },
    routes: [...routes.values()].sort((a, b) => b.alerts - a.alerts).slice(0, 50),
    rows: rows.slice(0, 500),
  });
});

analyticsAdminRoutes.get("/notifications", async (c) => {
  const f = filters(c);
  const customers = await canSeeCustomers(c);
  const db = c.get("db");
  const channel = c.req.query("channel") === "email" ? "email" : "whatsapp";
  const status = c.req.query("status")?.toUpperCase();
  const category = c.req.query("category");
  const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
  const start = new Date(Date.parse(`${f.from}T00:00:00+05:30`));
  const end = new Date(Date.parse(`${f.to}T23:59:59.999+05:30`));

  const table = channel === "email" ? emailLogs : whatsappLogs;
  const conds = [eq(table.tenantId, f.tenantId), gte(table.createdAt, start), lte(table.createdAt, end)];
  const where = and(...conds, ...(status ? [eq(table.status, status)] : []), ...(category ? [eq(table.category, category)] : []));
  const summary = await db.select({ category: table.category, status: table.status, n: sql<number>`count(*)` })
    .from(table).where(and(...conds)).groupBy(table.category, table.status);

  const limit = wantsCsv(c) ? MAX_EXPORT_ROWS : 100;
  const raw = channel === "email"
    ? await db.select().from(emailLogs).where(where).orderBy(desc(emailLogs.createdAt)).limit(limit).offset(wantsCsv(c) ? 0 : (page - 1) * 100)
    : await db.select().from(whatsappLogs).where(where).orderBy(desc(whatsappLogs.createdAt)).limit(limit).offset(wantsCsv(c) ? 0 : (page - 1) * 100);
  const rows = raw.map((r: any) => ({
    createdAt: r.createdAt, channel, category: r.category, status: r.status,
    to: channel === "email" ? (customers ? r.toEmail : maskEmail(r.toEmail)) : (customers ? r.toPhone : maskPhone(r.toPhone)),
    subject: r.subject ?? r.template ?? null, via: r.via ?? "resend", bookingId: r.bookingId ?? null, error: r.error ?? null,
    updatedAt: r.updatedAt ?? null,
  }));
  if (wantsCsv(c)) {
    return csv(c, `notifications-${channel}`, f, [
      { key: "createdAt", label: "Sent" }, { key: "category", label: "Type" }, { key: "status", label: "Status" }, { key: "to", label: "To" },
      { key: "subject", label: "Subject / template" }, { key: "via", label: "Via" }, { key: "bookingId", label: "Booking" }, { key: "error", label: "Error" },
    ], rows, customers);
  }
  return c.json({ filters: f, channel, customers, page, summary, rows });
});

// Website sign-ins with name + mobile number (lib/site-entries.ts), last seen in the period (India days).
// Names and numbers only for admins allowed to see customer details; masked otherwise.
analyticsAdminRoutes.get("/sign-ins", async (c) => {
  const f = filters(c);
  const customers = await canSeeCustomers(c);
  const csvWanted = wantsCsv(c);
  const page = Math.max(1, Number(c.req.query("page")) || 1);
  const size = csvWanted ? MAX_EXPORT_ROWS : 100;
  const { rows, totals } = await listEntries(c.get("db"), f.tenantId, `${f.from}T00:00:00+05:30`, `${f.to}T23:59:59.999+05:30`, size + 1, csvWanted ? 0 : (page - 1) * size);
  const shown = rows.slice(0, size).map((r) => ({
    name: customers ? r.name : r.name.replace(/^(.).*$/, "$1•••"), phone: customers ? r.phone : maskPhone(r.phone),
    entries: r.entries, firstSeenAt: r.firstSeenAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(),
  }));
  if (csvWanted) {
    return csv(c, "sign-ins", f, [
      { key: "name", label: "Name" }, { key: "phone", label: "Mobile" }, { key: "entries", label: "Times signed in" },
      { key: "firstSeenAt", label: "First sign-in (UTC)" }, { key: "lastSeenAt", label: "Last sign-in (UTC)" },
    ], shown, customers);
  }
  return c.json({ filters: f, customers, totals, rows: shown, page, hasMore: rows.length > size });
});

analyticsAdminRoutes.get("/referrals", async (c) => {
  const f = filters(c);
  const customers = await canSeeCustomers(c);
  const { rows, referrers, people } = await referralReport(c.env, c.get("db"), f.tenantId);
  const who = (id: string) => {
    const p = people.get(id);
    if (!p) return "(deleted account)";
    return customers ? [p.name, p.email].filter(Boolean).join(" · ") : (p.name ?? maskEmail(p.email) ?? id.slice(0, 8));
  };
  const referrerRows = [...referrers.entries()].map(([id, s]) => ({
    referrer: who(id), code: s.code, clicks: s.clicks ?? 0, joined: s.joined, booked: s.booked ?? s.rewarded, rewarded: s.rewarded, earned: s.earned,
    conversion: s.joined ? Math.round(((s.booked ?? s.rewarded) / s.joined) * 1000) / 10 : 0,
  })).sort((a, b) => b.booked - a.booked || b.joined - a.joined || b.clicks - a.clicks);
  const referralRows = rows
    .filter((r) => { const d = istOf(r.appliedAt); return d >= f.from && d <= f.to; })
    .sort((a, b) => b.appliedAt.localeCompare(a.appliedAt))
    .map((r) => ({ appliedAt: r.appliedAt, friend: who(r.friendId), referrer: who(r.referrerId), code: r.code, booked: Boolean(r.rewardedAt), bookedAt: r.rewardedAt, bookingId: r.bookingId }));
  if (wantsCsv(c)) {
    if (c.req.query("list") === "referrals") {
      return csv(c, "referrals", f, [
        { key: "appliedAt", label: "Joined" }, { key: "friend", label: "Friend" }, { key: "referrer", label: "Referred by" }, { key: "code", label: "Code" },
        { key: "booked", label: "Booked" }, { key: "bookedAt", label: "First booking" }, { key: "bookingId", label: "Booking" },
      ], referralRows, customers);
    }
    return csv(c, "referrers", f, [
      { key: "referrer", label: "Customer" }, { key: "code", label: "Code" }, { key: "clicks", label: "Link opens" }, { key: "joined", label: "Friends joined" },
      { key: "booked", label: "Friends booked" }, { key: "conversion", label: "Conversion %" }, { key: "rewarded", label: "Rewards paid" }, { key: "earned", label: "Earned" },
    ], referrerRows, customers);
  }
  const sum = (k: "clicks" | "joined" | "booked" | "earned") => referrerRows.reduce((n, r) => n + r[k], 0);
  return c.json({
    filters: f, customers, reward: REFERRAL_REWARD,
    summary: { referrers: referrerRows.filter((r) => r.clicks || r.joined).length, clicks: sum("clicks"), joined: sum("joined"), booked: sum("booked"), rewardsPaid: sum("earned"), joinedInRange: referralRows.length, bookedInRange: referralRows.filter((r) => r.booked).length },
    referrers: referrerRows.slice(0, 200), referrals: referralRows.slice(0, 500),
  });
});

// ── Fare drop details for the fare-alert report ─────────────────────────────────────────────────

type RawDb = { all: <T>(q: unknown) => Promise<T[]> };
const chunks = <T>(xs: T[], n = 90) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Latest fare per route + travel date + currency, customers by mobile / email, latest fare-drop WhatsApp per mobile. */
export async function fareDropDetails(db: RawDb, tenantId: string, alerts: Pick<FareAlert, "origin" | "destination" | "date" | "currency" | "phone" | "email">[]) {
  const current = new Map<string, { price: number; day: string }>();
  const byPhone = new Map<string, { customerId: string | null; name: string | null }>();
  const byEmail = new Map<string, { customerId: string | null; name: string | null }>();
  const whatsapp = new Map<string, { status: string; error: string | null; at: string }>();
  if (!alerts.length) return { current, byPhone, byEmail, whatsapp };

  const dates = [...new Set(alerts.map((a) => a.date))];
  for (const part of chunks(dates)) {
    const rows = await db.all<{ origin: string; destination: string; travel_date: string; currency: string; day: string; last_price: number }>(sql`
      SELECT fh.origin, fh.destination, fh.travel_date, fh.currency, fh.day, fh.last_price FROM fare_history fh
      WHERE fh.tenant_id = ${tenantId} AND fh.travel_date IN (${sql.join(part.map((d) => sql`${d}`), sql`, `)})
        AND fh.day = (SELECT MAX(f2.day) FROM fare_history f2 WHERE f2.tenant_id = fh.tenant_id AND f2.origin = fh.origin
          AND f2.destination = fh.destination AND f2.travel_date = fh.travel_date AND f2.currency = fh.currency)`);
    for (const r of rows) current.set(`${r.origin}-${r.destination}-${r.travel_date}-${r.currency}`, { price: Number(r.last_price), day: r.day });
  }
  const phones = [...new Set(alerts.map((a) => a.phone).filter((p): p is string => !!p))];
  const emails = [...new Set(alerts.map((a) => a.email?.toLowerCase()).filter((e): e is string => !!e))];
  for (const part of chunks(phones)) {
    const list = sql.join(part.map((p) => sql`${p}`), sql`, `);
    const us = await db.all<{ phone: string; name: string | null; customer_no: number | null }>(sql`SELECT u.phone, u.name, cn.customer_no FROM users u
      LEFT JOIN customer_numbers cn ON cn.user_id = u.id WHERE u.tenant_id = ${tenantId} AND u.role = 'CUSTOMER' AND u.phone IN (${list})`);
    for (const u of us) byPhone.set(u.phone, { customerId: u.customer_no ? `ZB${u.customer_no}` : null, name: u.name });
    const logs = await db.all<{ to_phone: string; status: string; error: string | null; created_at: string }>(sql`SELECT to_phone, status, error, created_at
      FROM whatsapp_logs WHERE tenant_id = ${tenantId} AND category = 'alert' AND to_phone IN (${list}) ORDER BY created_at`);
    for (const l of logs) whatsapp.set(l.to_phone, { status: l.status, error: l.error, at: l.created_at });
  }
  for (const part of chunks(emails)) {
    const us = await db.all<{ email: string; name: string | null; customer_no: number | null }>(sql`SELECT lower(u.email) AS email, u.name, cn.customer_no FROM users u
      LEFT JOIN customer_numbers cn ON cn.user_id = u.id WHERE u.tenant_id = ${tenantId} AND u.role = 'CUSTOMER' AND lower(u.email) IN (${sql.join(part.map((e) => sql`${e}`), sql`, `)})`);
    for (const u of us) byEmail.set(u.email, { customerId: u.customer_no ? `ZB${u.customer_no}` : null, name: u.name });
  }
  return { current, byPhone, byEmail, whatsapp };
}
