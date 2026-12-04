// Admin → Customers, Leads and Activity log (docs/crm.md).
//
// Access: full admins, and STAFF with the "Customers & leads" section (admin-access.ts). The automation
// rules and the staff activity log are full admins only. Every change to a lead is written to the lead's
// history (lead_activities) and to the audit log.
//
// GET   /api/admin/customers                 ?q (ZB number, name, mobile, email)&segment&origin&destination&page
// GET   /api/admin/customers/:ref            one profile (ref = ZB10001 or the account id)
// GET   /api/admin/leads                     ?status&assigned=me|none|<staffId>&due=1&q&page
// GET   /api/admin/leads/summary             counts for the dashboard
// GET   /api/admin/leads/staff               staff who can be given leads
// GET   /api/admin/leads/report              ?from&to   by status and by staff member
// GET   /api/admin/leads/rules               PUT (full admins)   POST /leads/rules/run (full admins)
// POST  /api/admin/leads                     add a lead by hand (customer ZB number or name + mobile)
// GET   /api/admin/leads/:id                 lead + history
// PATCH /api/admin/leads/:id                 { status?, assignedTo?, followUpAt?, note? }
// POST  /api/admin/leads/:id/activities      { kind: NOTE | CALL | WHATSAPP | EMAIL, text }
// GET   /api/admin/activity                  staff activity log (audit log), ?userId&entity&page   (full admins)

import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import type { Env, Variables } from "../../types.js";
import { audit } from "../../lib/agent-program.js";
import type { FareAlert } from "../../lib/fare-insights.js";
import { fareDropDetails } from "./analytics.js";
import { signInLabel } from "../../lib/sign-ins.js";
import {
  ACTIVITY_KINDS, LEAD_STATUSES, LEAD_STATUS_KEYS, OPEN_STATUSES, PAID_BOOKING, addActivity, assignOpenLeads, customerCode,
  ensureCustomerNumbers, getLeadRules, isOpenStatus, parseCustomerCode, runLeadRulesForTenant, salesStaff, saveLeadRules,
} from "../../lib/crm.js";

type C = Context<{ Bindings: Env; Variables: Variables }>;
type Db = { all: <T = unknown>(q: SQL) => Promise<T[]>; run: (q: SQL) => Promise<unknown> };
const dbOf = (c: C) => c.get("db") as unknown as Db;

export const customersAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const leadsAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const activityAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const PAGE = 50;
const FULL_ADMINS = ["SUPER_ADMIN", "TENANT_ADMIN"];
function requireFullAdmin(c: C) {
  if (!FULL_ADMINS.includes(c.get("userRole") ?? "")) throw new HTTPException(403, { message: "Only admins can do this" });
}
const pageOf = (c: C) => Math.max(1, Math.min(10_000, Number(c.req.query("page")) || 1));
const like = (q: string) => `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
const digits = (s: string) => s.replace(/\D/g, "");
const openList = sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `);
const statusLabel = (s: string) => LEAD_STATUSES.find((x) => x.key === s)?.label ?? s;

/** Name / mobile / email / ZB number search on users `u`. */
function customerSearch(q: string): SQL {
  const no = parseCustomerCode(q);
  const d = digits(q);
  const parts: SQL[] = [sql`u.name LIKE ${like(q)} ESCAPE '\\'`, sql`u.email LIKE ${like(q)} ESCAPE '\\'`];
  if (d.length >= 4) parts.push(sql`u.phone LIKE ${like(d)} ESCAPE '\\'`);
  if (no) parts.push(sql`cn.customer_no = ${no}`);
  return sql`(${sql.join(parts, sql` OR `)})`;
}

/**
 * Customer list filters (docs/crm.md):
 *   segment=booked        has a paid booking
 *   segment=not_booked    searched (with results) but never paid for a booking
 *   segment=unbooked_many 2+ different searches (route + date) with results and no paid booking
 *   segment=same_fare     searched the same route + date 3+ times without a paid booking
 *   origin / destination  searched or booked from / to this airport (3 letters)
 */
function customerFilters(c: C): SQL {
  const parts: SQL[] = [];
  const paid = sql`EXISTS (SELECT 1 FROM bookings b WHERE b.tenant_id = u.tenant_id AND b.user_id = u.id AND ${PAID_BOOKING("b")})`;
  const searched = (extra: SQL = sql``) => sql`EXISTS (SELECT 1 FROM search_events se WHERE se.tenant_id = u.tenant_id AND se.user_id = u.id AND se.outcome = 'RESULTS' ${extra})`;
  switch (c.req.query("segment")) {
    case "booked": parts.push(paid); break;
    case "not_booked": parts.push(sql`${searched()} AND NOT ${paid}`); break;
    case "unbooked_many": parts.push(sql`NOT ${paid} AND (SELECT COUNT(*) FROM search_events se WHERE se.tenant_id = u.tenant_id AND se.user_id = u.id AND se.outcome = 'RESULTS') >= 2`); break;
    case "same_fare": parts.push(sql`NOT ${paid} AND EXISTS (SELECT 1 FROM search_events se WHERE se.tenant_id = u.tenant_id AND se.user_id = u.id
      GROUP BY se.origin, se.destination, se.departure_date HAVING SUM(se.repeat_count) >= 3)`); break;
  }
  const iata = (v: string | undefined) => (v && /^[A-Za-z]{3}$/.test(v.trim()) ? v.trim().toUpperCase() : null);
  const o = iata(c.req.query("origin")), d = iata(c.req.query("destination"));
  if (o || d) {
    const se = sql.join([o ? sql`se.origin = ${o}` : null, d ? sql`se.destination = ${d}` : null].filter(Boolean) as SQL[], sql` AND `);
    const bk = sql.join([o ? sql`b.origin = ${o}` : null, d ? sql`b.destination = ${d}` : null].filter(Boolean) as SQL[], sql` AND `);
    parts.push(sql`(EXISTS (SELECT 1 FROM search_events se WHERE se.tenant_id = u.tenant_id AND se.user_id = u.id AND ${se})
      OR EXISTS (SELECT 1 FROM bookings b WHERE b.tenant_id = u.tenant_id AND b.user_id = u.id AND ${bk}))`);
  }
  return parts.length ? sql`AND ${sql.join(parts, sql` AND `)}` : sql``;
}

// ── Customers ───────────────────────────────────────────────────────────────────────────────────

customersAdminRoutes.get("/", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId"), page = pageOf(c);
  await ensureCustomerNumbers(db, tenantId);
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const where = sql`u.tenant_id = ${tenantId} AND u.role = 'CUSTOMER' ${q ? sql`AND ${customerSearch(q)}` : sql``} ${customerFilters(c)}`;
  const [{ total }] = await db.all<{ total: number }>(sql`SELECT COUNT(*) AS total FROM users u LEFT JOIN customer_numbers cn ON cn.user_id = u.id WHERE ${where}`);
  const rows = await db.all<any>(sql`
    SELECT u.id, cn.customer_no, u.name, u.phone, u.email, u.phone_verified, u.email_verified, u.is_active, u.created_at, u.last_login_at,
      (SELECT COALESCE(SUM(se.repeat_count), 0) FROM search_events se WHERE se.tenant_id = u.tenant_id AND se.user_id = u.id) AS searches,
      (SELECT MAX(se.last_seen_at) FROM search_events se WHERE se.tenant_id = u.tenant_id AND se.user_id = u.id) AS last_search_at,
      (SELECT COUNT(*) FROM bookings b WHERE b.tenant_id = u.tenant_id AND b.user_id = u.id) AS bookings,
      (SELECT COUNT(*) FROM bookings b WHERE b.tenant_id = u.tenant_id AND b.user_id = u.id AND ${PAID_BOOKING("b")}) AS paid_bookings,
      l.id AS lead_id, l.status AS lead_status
    FROM users u
    LEFT JOIN customer_numbers cn ON cn.user_id = u.id
    LEFT JOIN leads l ON l.tenant_id = u.tenant_id AND l.user_id = u.id
    WHERE ${where}
    ORDER BY u.created_at DESC
    LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`);
  return c.json({
    total: Number(total), page, pageSize: PAGE,
    customers: rows.map((r) => ({
      id: r.id, customerId: customerCode(r.customer_no), name: r.name, phone: r.phone, email: r.email,
      phoneVerified: !!r.phone_verified, emailVerified: !!r.email_verified, active: !!r.is_active,
      registeredAt: r.created_at, lastLoginAt: r.last_login_at, searches: Number(r.searches), lastSearchAt: r.last_search_at,
      bookings: Number(r.bookings), paidBookings: Number(r.paid_bookings),
      lead: r.lead_id ? { id: r.lead_id, status: r.lead_status, label: statusLabel(r.lead_status) } : null,
    })),
  });
});

customersAdminRoutes.get("/:ref", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId");
  await ensureCustomerNumbers(db, tenantId);
  const ref = c.req.param("ref");
  const no = parseCustomerCode(ref);
  const [u] = await db.all<any>(sql`
    SELECT u.id, cn.customer_no, u.name, u.phone, u.email, u.phone_verified, u.email_verified, u.is_active, u.whatsapp_opt_in,
      u.preferred_currency, u.preferred_language, u.social_provider, u.created_at, u.last_login_at
    FROM users u LEFT JOIN customer_numbers cn ON cn.user_id = u.id
    WHERE u.tenant_id = ${tenantId} AND u.role = 'CUSTOMER' AND ${no ? sql`cn.customer_no = ${no}` : sql`u.id = ${ref}`}
    LIMIT 1`);
  if (!u) throw new HTTPException(404, { message: "Customer not found" });

  const phone = u.phone as string | null, email = u.email as string | null;
  const [searches, bookings, whatsapp, emails, enquiries, visas, leadRows] = await Promise.all([
    db.all<any>(sql`SELECT id, origin, destination, departure_date, return_date, trip_type, adults, children, infants, cabin_class,
        outcome, result_count, lowest_fare, currency, repeat_count, first_seen_at, last_seen_at, fare_selected_at, booking_id, device
      FROM search_events WHERE tenant_id = ${tenantId} AND user_id = ${u.id} ORDER BY last_seen_at DESC LIMIT 200`),
    db.all<any>(sql`SELECT b.id, b.status, b.origin, b.destination, b.departure_date, b.return_date, b.pnr, b.total_amount, b.currency,
        b.adult_count, b.child_count, b.infant_count, b.created_at, b.supplier,
        json_extract(b.flight_data, '$.airlineName') AS airline_name, json_extract(b.flight_data, '$.airline') AS airline,
        json_extract(b.flight_data, '$.flightNumber') AS flight_number, ${PAID_BOOKING("b")} AS paid,
        (SELECT p.first_name || ' ' || p.last_name FROM booking_passengers p WHERE p.booking_id = b.id ORDER BY p.rowid LIMIT 1) AS lead_passenger
      FROM bookings b WHERE b.tenant_id = ${tenantId} AND (b.user_id = ${u.id} ${phone ? sql`OR b.contact_phone = ${phone}` : sql``})
      ORDER BY b.created_at DESC LIMIT 100`),
    phone ? db.all<any>(sql`SELECT category, template, status, error, booking_id, created_at FROM whatsapp_logs
      WHERE tenant_id = ${tenantId} AND to_phone = ${phone} ORDER BY created_at DESC LIMIT 100`) : Promise.resolve([]),
    email ? db.all<any>(sql`SELECT subject, category, status, error, created_at FROM email_logs
      WHERE tenant_id = ${tenantId} AND lower(to_email) = lower(${email}) ORDER BY created_at DESC LIMIT 100`) : Promise.resolve([]),
    db.all<any>(sql`SELECT id, type, message, status, booking_id, created_at FROM support_requests
      WHERE tenant_id = ${tenantId} AND (user_id = ${u.id} ${phone ? sql`OR contact_phone = ${phone}` : sql``}) ORDER BY created_at DESC LIMIT 50`),
    phone ? db.all<any>(sql`SELECT id, reference, service, status, created_at FROM visa_applications
      WHERE tenant_id = ${tenantId} AND phone = ${phone} ORDER BY created_at DESC LIMIT 50`) : Promise.resolve([]),
    db.all<any>(sql`SELECT l.*, s.name AS staff_name, s.email AS staff_email FROM leads l LEFT JOIN users s ON s.id = l.assigned_to
      WHERE l.tenant_id = ${tenantId} AND l.user_id = ${u.id} LIMIT 1`),
  ]);
  const lead = leadRows[0] ? leadOut(leadRows[0]) : null;
  // Tables from migration 0008: read separately so the profile still opens if they are not there yet.
  const [flightRows, signInRows] = await Promise.all([
    searches.length ? db.all<any>(sql`SELECT f.search_event_id, f.airline_code, f.airline_name, f.flight_number, f.departure_time, f.stops
      FROM search_event_flights f JOIN search_events se ON se.id = f.search_event_id
      WHERE se.tenant_id = ${tenantId} AND se.user_id = ${u.id}`).catch(() => []) : Promise.resolve([]),
    db.all<any>(sql`SELECT method, device, country, created_at FROM customer_sign_ins
      WHERE tenant_id = ${tenantId} AND user_id = ${u.id} ORDER BY created_at DESC LIMIT 100`).catch(() => []),
  ]);
  const flightOf = new Map<string, any>(flightRows.map((f: any) => [f.search_event_id, f]));
  const fareAlerts = await customerFareAlerts(c, tenantId, phone, email);
  const history = lead ? await activities(db, lead.id) : [];

  // Searches per route + travel date (how often they came back to the same fare).
  const repeated = new Map<string, { route: string; date: string; searches: number; last: string }>();
  for (const s of searches) {
    const k = `${s.origin}-${s.destination}-${s.departure_date}`;
    const r = repeated.get(k) ?? { route: `${s.origin} → ${s.destination}`, date: s.departure_date, searches: 0, last: s.last_seen_at };
    r.searches += Number(s.repeat_count); if (s.last_seen_at > r.last) r.last = s.last_seen_at;
    repeated.set(k, r);
  }

  return c.json({
    customer: {
      id: u.id, customerId: customerCode(u.customer_no), name: u.name, phone, email,
      phoneVerified: !!u.phone_verified, emailVerified: !!u.email_verified, active: !!u.is_active,
      registeredAt: u.created_at, lastLoginAt: u.last_login_at, signUpMethod: u.social_provider ? `Google / social (${u.social_provider})` : phone && u.phone_verified ? "Mobile + WhatsApp code" : "Email",
      preferences: { currency: u.preferred_currency, language: u.preferred_language, whatsappOptIn: !!u.whatsapp_opt_in },
    },
    stats: {
      searches: searches.reduce((a, s) => a + Number(s.repeat_count), 0), bookings: bookings.length,
      paidBookings: bookings.filter((b) => Number(b.paid)).length, lastSearchAt: searches[0]?.last_seen_at ?? null,
    },
    repeatedRoutes: [...repeated.values()].sort((a, b) => b.searches - a.searches).slice(0, 10),
    searches: searches.map((s) => ({
      id: s.id, origin: s.origin, destination: s.destination, departureDate: s.departure_date, returnDate: s.return_date, tripType: s.trip_type,
      passengers: Number(s.adults) + Number(s.children) + Number(s.infants), cabin: s.cabin_class, outcome: s.outcome, results: Number(s.result_count),
      lowestFare: s.lowest_fare === null ? null : Number(s.lowest_fare), currency: s.currency, times: Number(s.repeat_count),
      firstSeenAt: s.first_seen_at, lastSeenAt: s.last_seen_at, selectedFare: !!s.fare_selected_at, bookingId: s.booking_id, device: s.device,
      flight: flightOut(flightOf.get(s.id)),
    })),
    signIns: signInRows.map((r: any) => ({ method: r.method, label: signInLabel(r.method), device: r.device, country: r.country, at: r.created_at })),
    bookings: bookings.map(bookingOut),
    whatsapp: whatsapp.map((w) => ({ category: w.category, template: w.template, status: w.status, error: w.error, bookingId: w.booking_id, at: w.created_at })),
    emails: emails.map((e) => ({ subject: e.subject, category: e.category, status: e.status, error: e.error, at: e.created_at })),
    enquiries: [
      ...enquiries.map((e) => ({ kind: "Support", id: e.id, title: e.type, detail: e.message, status: e.status, at: e.created_at, bookingId: e.booking_id })),
      ...visas.map((v) => ({ kind: "Visa", id: v.id, title: v.reference, detail: safeServiceName(v.service), status: v.status, at: v.created_at, bookingId: null })),
    ].sort((a, b) => String(b.at).localeCompare(String(a.at))),
    lead, history, fareAlerts,
  });
});

/** The cheapest flight a search showed (search_event_flights), or null when it wasn't recorded. */
function flightOut(f: any) {
  if (!f) return null;
  return { airline: f.airline_name ?? f.airline_code ?? null, airlineCode: f.airline_code ?? null, flightNumber: f.flight_number ?? null,
    departureTime: f.departure_time ?? null, stops: f.stops === null || f.stops === undefined ? null : Number(f.stops) };
}

/** The customer's fare alerts (KV, matched by mobile / email) with the current fare and the difference. */
async function customerFareAlerts(c: C, tenantId: string, phone: string | null, email: string | null) {
  if (!phone && !email) return [];
  const mine: FareAlert[] = [];
  try {
    const kv = c.env.FARE_CACHE_KV;
    let cursor: string | undefined, read = 0;
    do {
      const page = await kv.list({ prefix: `falert:${tenantId}:`, cursor, limit: 1000 });
      for (const { name } of page.keys) {
        const a = await kv.get(name, "json").catch(() => null) as FareAlert | null;
        if (a && ((phone && a.phone === phone) || (email && a.email?.toLowerCase() === email.toLowerCase()))) mine.push(a);
      }
      read += page.keys.length;
      cursor = page.list_complete || read >= 5000 ? undefined : page.cursor;
    } while (cursor);
  } catch { return []; }
  if (!mine.length) return [];
  const d = await fareDropDetails(dbOf(c) as never, tenantId, mine);
  return mine.sort((a, b) => b.createdAt - a.createdAt).map((a) => {
    const cur = d.current.get(`${a.origin}-${a.destination}-${a.date}-${a.currency}`) ?? null;
    const prev = a.seenPrice ?? null;
    return {
      id: a.id, createdAt: new Date(a.createdAt).toISOString(), origin: a.origin, destination: a.destination, travelDate: a.date, currency: a.currency,
      previousFare: prev, currentFare: cur?.price ?? null, difference: prev !== null && cur ? Math.round(prev - cur.price) : null,
      targetPrice: a.targetPrice, notifications: a.notifications, lastNotifiedPrice: a.lastPrice,
      channels: [a.phone && "WhatsApp", a.email && "Email", a.push && "Push"].filter(Boolean),
    };
  });
}

function safeServiceName(s: unknown) {
  try { const o = typeof s === "string" ? JSON.parse(s) : s; return o?.name ? `${o.country ?? ""} ${o.name}`.trim() : null; } catch { return null; }
}

function bookingOut(b: any) {
  return {
    id: b.id, status: b.status, origin: b.origin, destination: b.destination, departureDate: b.departure_date, returnDate: b.return_date,
    pnr: b.pnr, amount: Number(b.total_amount), currency: b.currency, passengers: Number(b.adult_count) + Number(b.child_count) + Number(b.infant_count),
    leadPassenger: b.lead_passenger ?? null, airline: b.airline_name ?? b.airline ?? null, flightNumber: b.flight_number ?? null,
    paid: !!Number(b.paid), createdAt: b.created_at,
  };
}

// ── Leads ───────────────────────────────────────────────────────────────────────────────────────

function leadOut(l: any) {
  return {
    id: l.id, userId: l.user_id, customerId: customerCode(l.customer_no), name: l.name, phone: l.phone, email: l.email,
    status: l.status, statusLabel: statusLabel(l.status), open: isOpenStatus(l.status),
    origin: l.origin, destination: l.destination, departureDate: l.departure_date, searches: Number(l.searches), lastSearchAt: l.last_search_at,
    lowestFare: l.lowest_fare === null || l.lowest_fare === undefined ? null : Number(l.lowest_fare), currency: l.currency,
    assignedTo: l.assigned_to ? { id: l.assigned_to, name: l.staff_name ?? l.staff_email ?? "Staff" } : null,
    followUpAt: l.follow_up_at, source: l.source, bookingId: l.booking_id, createdAt: l.created_at, updatedAt: l.updated_at, closedAt: l.closed_at,
  };
}

async function activities(db: Db, leadId: string) {
  const rows = await db.all<any>(sql`SELECT a.*, s.name AS staff_name, s.email AS staff_email FROM lead_activities a
    LEFT JOIN users s ON s.id = a.staff_id WHERE a.lead_id = ${leadId} ORDER BY a.created_at DESC, a.rowid DESC LIMIT 300`);
  return rows.map((a) => ({
    id: a.id, kind: a.kind, text: a.text, fromStatus: a.from_status, toStatus: a.to_status, at: a.created_at,
    by: a.staff_id ? (a.staff_name ?? a.staff_email ?? "Staff") : "Automatic",
  }));
}

async function loadLead(db: Db, tenantId: string, id: string) {
  const [l] = await db.all<any>(sql`SELECT l.*, cn.customer_no, s.name AS staff_name, s.email AS staff_email FROM leads l
    LEFT JOIN customer_numbers cn ON cn.user_id = l.user_id LEFT JOIN users s ON s.id = l.assigned_to
    WHERE l.tenant_id = ${tenantId} AND l.id = ${id} LIMIT 1`);
  if (!l) throw new HTTPException(404, { message: "Lead not found" });
  return l;
}

leadsAdminRoutes.get("/summary", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId"), me = c.get("userId") ?? "";
  const endToday = new Date(Date.parse(`${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}T00:00:00+05:30`) + 86_400_000).toISOString();
  const [r] = await db.all<any>(sql`SELECT
      SUM(status IN (${openList})) AS open,
      SUM(status = 'HOT') AS hot,
      SUM(status IN (${openList}) AND follow_up_at IS NOT NULL AND follow_up_at < ${endToday}) AS due,
      SUM(status IN (${openList}) AND assigned_to IS NULL) AS unassigned,
      SUM(status IN (${openList}) AND assigned_to = ${me}) AS mine,
      SUM(status = 'BOOKED' AND closed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')) AS booked30
    FROM leads WHERE tenant_id = ${tenantId}`);
  const byStatus = await db.all<{ status: string; n: number }>(sql`SELECT status, COUNT(*) AS n FROM leads WHERE tenant_id = ${tenantId} GROUP BY status`);
  return c.json({
    open: Number(r?.open ?? 0), hot: Number(r?.hot ?? 0), due: Number(r?.due ?? 0), unassigned: Number(r?.unassigned ?? 0), mine: Number(r?.mine ?? 0),
    booked30: Number(r?.booked30 ?? 0), byStatus: Object.fromEntries(byStatus.map((s) => [s.status, Number(s.n)])),
  });
});

leadsAdminRoutes.get("/staff", async (c) => c.json({ staff: (await salesStaff(dbOf(c), c.get("tenantId"))).map((s) => ({ id: s.id, name: s.name ?? s.email, open: Number(s.open) })) }));

leadsAdminRoutes.get("/report", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId");
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const to = day.test(c.req.query("to") ?? "") ? c.req.query("to")! : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const from = day.test(c.req.query("from") ?? "") ? c.req.query("from")! : new Date(Date.parse(to) - 29 * 86_400_000).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${from}T00:00:00+05:30`)).toISOString(), end = new Date(Date.parse(`${to}T00:00:00+05:30`) + 86_400_000).toISOString();
  const byStaff = await db.all<any>(sql`SELECT l.assigned_to, s.name, s.email, COUNT(*) AS leads,
      SUM(l.status IN (${openList})) AS open, SUM(l.status = 'BOOKED') AS booked, SUM(l.status IN ('NOT_INTERESTED','LOST')) AS lost,
      (SELECT COUNT(*) FROM lead_activities a WHERE a.tenant_id = l.tenant_id AND a.staff_id = l.assigned_to AND a.kind IN ('CALL','WHATSAPP','EMAIL','NOTE')
        AND a.created_at >= ${start} AND a.created_at < ${end}) AS contacts
    FROM leads l LEFT JOIN users s ON s.id = l.assigned_to
    WHERE l.tenant_id = ${tenantId} AND l.created_at >= ${start} AND l.created_at < ${end}
    GROUP BY l.assigned_to ORDER BY booked DESC, leads DESC`);
  const byStatus = await db.all<{ status: string; n: number }>(sql`SELECT status, COUNT(*) AS n FROM leads
    WHERE tenant_id = ${tenantId} AND created_at >= ${start} AND created_at < ${end} GROUP BY status`);
  const total = byStatus.reduce((a, s) => a + Number(s.n), 0), booked = Number(byStatus.find((s) => s.status === "BOOKED")?.n ?? 0);
  return c.json({
    from, to, total, booked, conversion: total ? Math.round((booked / total) * 1000) / 10 : 0,
    byStatus: LEAD_STATUSES.map((s) => ({ status: s.key, label: s.label, leads: Number(byStatus.find((x) => x.status === s.key)?.n ?? 0) })),
    byStaff: byStaff.map((r) => ({
      staffId: r.assigned_to, staff: r.assigned_to ? (r.name ?? r.email ?? "Staff") : "Not assigned", leads: Number(r.leads), open: Number(r.open),
      booked: Number(r.booked), lost: Number(r.lost), contacts: Number(r.contacts), conversion: Number(r.leads) ? Math.round((Number(r.booked) / Number(r.leads)) * 1000) / 10 : 0,
    })),
  });
});

leadsAdminRoutes.get("/rules", async (c) => c.json({ rules: await getLeadRules(c.env, c.get("tenantId")) }));
const rulesBody = z.object({
  enabled: z.boolean().optional(), hotSearches: z.number().int().min(2).max(50).optional(), hotDays: z.number().int().min(1).max(60).optional(),
  followUpHours: z.number().int().min(1).max(720).optional(), autoAssign: z.boolean().optional(),
});
leadsAdminRoutes.put("/rules", async (c) => {
  requireFullAdmin(c);
  const body = rulesBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new HTTPException(400, { message: "Check the rule values" });
  const before = await getLeadRules(c.env, c.get("tenantId"));
  const rules = await saveLeadRules(c.env, c.get("tenantId"), { ...before, ...body.data }, c.get("userId") ?? null);
  await audit(c.get("db"), { tenantId: c.get("tenantId"), userId: c.get("userId"), action: "LEAD_RULES_UPDATED", entity: "LeadRules", before, after: rules });
  return c.json({ rules });
});
leadsAdminRoutes.post("/rules/run", async (c) => {
  requireFullAdmin(c);
  const result = await runLeadRulesForTenant(dbOf(c), c.get("tenantId"), await getLeadRules(c.env, c.get("tenantId")));
  return c.json({ result });
});

leadsAdminRoutes.get("/", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId"), page = pageOf(c), me = c.get("userId") ?? "";
  const status = c.req.query("status") ?? "";
  const assigned = c.req.query("assigned") ?? "";
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const parts: SQL[] = [sql`l.tenant_id = ${tenantId}`];
  if (status === "OPEN") parts.push(sql`l.status IN (${openList})`);
  else if ((LEAD_STATUS_KEYS as string[]).includes(status)) parts.push(sql`l.status = ${status}`);
  if (assigned === "me") parts.push(sql`l.assigned_to = ${me}`);
  else if (assigned === "none") parts.push(sql`l.assigned_to IS NULL`);
  else if (assigned) parts.push(sql`l.assigned_to = ${assigned}`);
  if (c.req.query("due") === "1") {
    const endToday = new Date(Date.parse(`${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}T00:00:00+05:30`) + 86_400_000).toISOString();
    parts.push(sql`l.status IN (${openList}) AND l.follow_up_at IS NOT NULL AND l.follow_up_at < ${endToday}`);
  }
  if (q) {
    const no = parseCustomerCode(q), d = digits(q);
    const s: SQL[] = [sql`l.name LIKE ${like(q)} ESCAPE '\\'`, sql`l.email LIKE ${like(q)} ESCAPE '\\'`, sql`(l.origin || '-' || l.destination) LIKE ${like(q.toUpperCase())} ESCAPE '\\'`];
    if (d.length >= 4) s.push(sql`l.phone LIKE ${like(d)} ESCAPE '\\'`);
    if (no) s.push(sql`cn.customer_no = ${no}`);
    parts.push(sql`(${sql.join(s, sql` OR `)})`);
  }
  const where = sql.join(parts, sql` AND `);
  const [{ total }] = await db.all<{ total: number }>(sql`SELECT COUNT(*) AS total FROM leads l LEFT JOIN customer_numbers cn ON cn.user_id = l.user_id WHERE ${where}`);
  const rows = await db.all<any>(sql`SELECT l.*, cn.customer_no, s.name AS staff_name, s.email AS staff_email FROM leads l
    LEFT JOIN customer_numbers cn ON cn.user_id = l.user_id LEFT JOIN users s ON s.id = l.assigned_to
    WHERE ${where}
    ORDER BY (l.status = 'HOT') DESC, (l.follow_up_at IS NULL), l.follow_up_at, l.updated_at DESC
    LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`);
  return c.json({ total: Number(total), page, pageSize: PAGE, leads: rows.map(leadOut), statuses: LEAD_STATUSES });
});

const newLead = z.object({
  customer: z.string().trim().max(60).optional(),           // ZB number or account id
  name: z.string().trim().max(120).optional(), phone: z.string().trim().max(20).optional(), email: z.string().trim().email().max(200).optional().or(z.literal("")),
  origin: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional().or(z.literal("")),
  destination: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional().or(z.literal("")),
  departureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  note: z.string().trim().max(2000).optional(),
});
leadsAdminRoutes.post("/", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId"), staffId = c.get("userId") ?? null;
  const p = newLead.safeParse(await c.req.json().catch(() => null));
  if (!p.success) throw new HTTPException(400, { message: "Check the lead details (airport codes are 3 letters, dates YYYY-MM-DD)" });
  const b = p.data;
  await ensureCustomerNumbers(db, tenantId);
  let user: any = null;
  if (b.customer) {
    const no = parseCustomerCode(b.customer);
    [user] = await db.all<any>(sql`SELECT u.id, u.name, u.phone, u.email FROM users u LEFT JOIN customer_numbers cn ON cn.user_id = u.id
      WHERE u.tenant_id = ${tenantId} AND u.role = 'CUSTOMER' AND ${no ? sql`cn.customer_no = ${no}` : sql`u.id = ${b.customer}`} LIMIT 1`);
    if (!user) throw new HTTPException(404, { message: "No customer with that number" });
  } else if (b.phone && digits(b.phone).length >= 8) {
    const d = digits(b.phone);
    [user] = await db.all<any>(sql`SELECT id, name, phone, email FROM users WHERE tenant_id = ${tenantId} AND role = 'CUSTOMER'
      AND (phone = ${b.phone} OR phone LIKE ${"%" + d.slice(-10)}) LIMIT 1`);
  }
  if (!user && !b.name && !b.phone) throw new HTTPException(400, { message: "Enter a customer number, or a name and mobile number" });
  if (user) {
    const [ex] = await db.all<any>(sql`SELECT id FROM leads WHERE tenant_id = ${tenantId} AND user_id = ${user.id} LIMIT 1`);
    if (ex) throw new HTTPException(409, { message: "This customer already has a lead — open it to update it" });
  }
  const id = crypto.randomUUID(), now = new Date().toISOString();
  await db.run(sql`INSERT INTO leads (id, tenant_id, user_id, name, phone, email, status, origin, destination, departure_date, source, created_by,
      assigned_to, follow_up_at, created_at, updated_at)
    VALUES (${id}, ${tenantId}, ${user?.id ?? null}, ${user?.name ?? b.name ?? null}, ${user?.phone ?? b.phone ?? null}, ${user?.email ?? (b.email || null)},
      'NEW', ${b.origin || null}, ${b.destination || null}, ${b.departureDate || null}, 'MANUAL', ${staffId},
      ${c.get("userRole") === "STAFF" ? staffId : null}, ${now}, ${now}, ${now})`);
  await addActivity(db, { tenantId, leadId: id, staffId, kind: "CREATED", toStatus: "NEW", text: b.note || "Added by hand" });
  await audit(c.get("db"), { tenantId, userId: staffId, action: "LEAD_CREATED", entity: "Lead", entityId: id, after: { ...b } });
  return c.json({ lead: leadOut(await loadLead(db, tenantId, id)) }, 201);
});

leadsAdminRoutes.get("/:id", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId");
  const l = await loadLead(db, tenantId, c.req.param("id"));
  return c.json({ lead: leadOut(l), history: await activities(db, l.id), statuses: LEAD_STATUSES, staff: (await salesStaff(db, tenantId)).map((s) => ({ id: s.id, name: s.name ?? s.email })) });
});

const patch = z.object({
  status: z.enum(LEAD_STATUS_KEYS as [string, ...string[]]).optional(),
  assignedTo: z.string().max(60).nullable().optional(),
  followUpAt: z.string().datetime({ offset: true }).nullable().optional(),
  note: z.string().trim().max(2000).optional(),
});
leadsAdminRoutes.patch("/:id", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId"), staffId = c.get("userId") ?? null;
  const p = patch.safeParse(await c.req.json().catch(() => null));
  if (!p.success) throw new HTTPException(400, { message: "Check the lead update" });
  const l = await loadLead(db, tenantId, c.req.param("id"));
  const b = p.data, now = new Date().toISOString();
  const sets: SQL[] = [];
  if (b.status && b.status !== l.status) {
    const closing = !isOpenStatus(b.status);
    sets.push(sql`status = ${b.status}`, closing ? sql`closed_at = ${now}, follow_up_at = NULL` : sql`closed_at = NULL`);
    await addActivity(db, { tenantId, leadId: l.id, staffId, kind: "STATUS", fromStatus: l.status, toStatus: b.status, text: b.note ?? null, at: now });
  }
  if (b.assignedTo !== undefined && b.assignedTo !== l.assigned_to) {
    let name = "nobody";
    if (b.assignedTo) {
      const [s] = await db.all<any>(sql`SELECT name, email FROM users WHERE id = ${b.assignedTo} AND tenant_id = ${tenantId}
        AND role IN ('SUPER_ADMIN','TENANT_ADMIN','STAFF') AND is_active = 1 LIMIT 1`);
      if (!s) throw new HTTPException(400, { message: "That staff member can't be given leads" });
      name = s.name ?? s.email;
    }
    sets.push(sql`assigned_to = ${b.assignedTo}`);
    await addActivity(db, { tenantId, leadId: l.id, staffId, kind: "ASSIGN", text: `Assigned to ${name}`, at: now });
  }
  if (b.followUpAt !== undefined && !(b.status && !isOpenStatus(b.status))) {
    const at = b.followUpAt ? new Date(b.followUpAt).toISOString() : null;
    if (at !== l.follow_up_at) {
      sets.push(sql`follow_up_at = ${at}`);
      await addActivity(db, { tenantId, leadId: l.id, staffId, kind: "FOLLOW_UP", text: at ? `Follow-up set for ${at}` : "Follow-up cleared", at: now });
    }
  }
  if (!sets.length && b.note) await addActivity(db, { tenantId, leadId: l.id, staffId, kind: "NOTE", text: b.note, at: now });
  if (sets.length) {
    await db.run(sql`UPDATE leads SET ${sql.join(sets, sql`, `)}, updated_at = ${now} WHERE id = ${l.id}`);
    await audit(c.get("db"), { tenantId, userId: staffId, action: "LEAD_UPDATED", entity: "Lead", entityId: l.id,
      before: { status: l.status, assignedTo: l.assigned_to, followUpAt: l.follow_up_at }, after: b });
  }
  const fresh = await loadLead(db, tenantId, l.id);
  return c.json({ lead: leadOut(fresh), history: await activities(db, l.id) });
});

const activityBody = z.object({ kind: z.enum(["NOTE", "CALL", "WHATSAPP", "EMAIL"]), text: z.string().trim().max(2000).optional() });
leadsAdminRoutes.post("/:id/activities", async (c) => {
  const db = dbOf(c), tenantId = c.get("tenantId"), staffId = c.get("userId") ?? null;
  const p = activityBody.safeParse(await c.req.json().catch(() => null));
  if (!p.success || (p.data.kind === "NOTE" && !p.data.text)) throw new HTTPException(400, { message: "Write a note" });
  const l = await loadLead(db, tenantId, c.req.param("id"));
  const now = new Date().toISOString();
  const text = p.data.text || ({ CALL: "Called the customer", WHATSAPP: "Opened WhatsApp chat", EMAIL: "Opened email" } as Record<string, string>)[p.data.kind];
  await addActivity(db, { tenantId, leadId: l.id, staffId, kind: p.data.kind, text, at: now });
  await db.run(sql`UPDATE leads SET updated_at = ${now} WHERE id = ${l.id}`);
  return c.json({ history: await activities(db, l.id) }, 201);
});

// Kept for the Leads page "Assign now" button (same as the hourly Rule E).
leadsAdminRoutes.post("/assign", async (c) => {
  requireFullAdmin(c);
  return c.json({ assigned: await assignOpenLeads(dbOf(c), c.get("tenantId")) });
});

// ── Staff activity log ──────────────────────────────────────────────────────────────────────────

activityAdminRoutes.get("/", async (c) => {
  requireFullAdmin(c);
  const db = dbOf(c), tenantId = c.get("tenantId"), page = pageOf(c);
  const parts: SQL[] = [sql`a.tenant_id = ${tenantId}`];
  const userId = c.req.query("userId"), entity = c.req.query("entity");
  if (userId) parts.push(sql`a.user_id = ${userId}`);
  if (entity) parts.push(sql`a.entity = ${entity}`);
  const where = sql.join(parts, sql` AND `);
  const [{ total }] = await db.all<{ total: number }>(sql`SELECT COUNT(*) AS total FROM audit_logs a WHERE ${where}`);
  const rows = await db.all<any>(sql`SELECT a.id, a.action, a.entity, a.entity_id, a.created_at, a.ip_address, u.name, u.email, u.role
    FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE ${where} ORDER BY a.created_at DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`);
  const entities = await db.all<{ entity: string }>(sql`SELECT DISTINCT entity FROM audit_logs WHERE tenant_id = ${tenantId} ORDER BY entity`);
  const people = await db.all<any>(sql`SELECT id, name, email FROM users WHERE tenant_id = ${tenantId} AND role IN ('SUPER_ADMIN','TENANT_ADMIN','STAFF') ORDER BY name`);
  return c.json({
    total: Number(total), page, pageSize: PAGE, entities: entities.map((e) => e.entity), staff: people.map((p) => ({ id: p.id, name: p.name ?? p.email })),
    rows: rows.map((r) => ({ id: r.id, action: r.action, entity: r.entity, entityId: r.entity_id, at: r.created_at, by: r.name ?? r.email ?? "System / service", role: r.role ?? null })),
  });
});

export { ACTIVITY_KINDS };
