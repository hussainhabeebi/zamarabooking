// Customers & leads (docs/crm.md, migration 0007_customers_crm.sql).
//
// Customer numbers: every customer account gets a permanent number, shown as ZB10001, ZB10002… in
// sign-up order. A number is never reused or changed; the same verified mobile number always signs in to
// the same account (users_tenant_phone_idx), so it keeps its number.
//
// Leads: one per customer account. The hourly rules (runLeadRules, cron) only read searches / bookings
// and write the three CRM tables — they never touch bookings, payments or notifications:
//   Rule A  repeated searches   the same route + travel date searched `hotSearches` times in `hotDays` days → Hot lead
//   Rule B  no booking          searched (with results) and no booking `followUpHours` later → New lead, follow-up due now
//   Rule D  booking             a paid booking by the customer → Booked, follow-up cleared
//   Rule E  staff assignment    open leads without staff go to the active staff member (with the Customers &
//                               leads section) who has the fewest open leads
// Rule C (fare drops) is the existing fare-alert system (lib/fare-insights.ts) and is reported, not changed.

import { sql, type SQL } from "drizzle-orm";
import type { Env } from "../types.js";

type Db = { all: <T = unknown>(q: SQL) => Promise<T[]>; run: (q: SQL) => Promise<unknown> };

export const CUSTOMER_NO_START = 10000;
export const customerCode = (no: number | null | undefined) => (no ? `ZB${no}` : null);
/** "ZB10001", "zb 10001" or "10001" → 10001. */
export function parseCustomerCode(s: string): number | null {
  const m = /^\s*(?:zb\s*-?\s*)?(\d{5,9})\s*$/i.exec(s);
  return m ? Number(m[1]) : null;
}

export const LEAD_STATUSES = [
  { key: "NEW", label: "New lead", open: true },
  { key: "INTERESTED", label: "Interested", open: true },
  { key: "HOT", label: "Hot lead", open: true },
  { key: "FOLLOW_UP", label: "Follow-up required", open: true },
  { key: "NEGOTIATION", label: "Price negotiation", open: true },
  { key: "BOOKED", label: "Booked", open: false },
  { key: "NOT_INTERESTED", label: "Not interested", open: false },
  { key: "LOST", label: "Lost lead", open: false },
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number]["key"];
export const LEAD_STATUS_KEYS = LEAD_STATUSES.map((s) => s.key) as LeadStatus[];
export const OPEN_STATUSES = LEAD_STATUSES.filter((s) => s.open).map((s) => s.key) as LeadStatus[];
export const isOpenStatus = (s: string) => (OPEN_STATUSES as string[]).includes(s);
// Statuses the "repeated searches" rule may raise to Hot (never overrides a status staff chose later).
const RAISE_TO_HOT: LeadStatus[] = ["NEW", "INTERESTED", "FOLLOW_UP"];

export const ACTIVITY_KINDS = ["NOTE", "CALL", "WHATSAPP", "EMAIL", "STATUS", "ASSIGN", "FOLLOW_UP", "CREATED", "SYSTEM"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

// ── Automation rules (per tenant, KV) ───────────────────────────────────────────────────────────

export interface LeadRules {
  enabled: boolean;        // run the hourly rules at all
  hotSearches: number;     // Rule A: searches of the same route + date …
  hotDays: number;         // … within this many days
  followUpHours: number;   // Rule B: hours after the last search with no booking
  autoAssign: boolean;     // Rule E
  updatedAt?: string;
  updatedBy?: string | null;
}
export const DEFAULT_RULES: LeadRules = { enabled: true, hotSearches: 5, hotDays: 7, followUpHours: 24, autoAssign: true };
const rulesKey = (tenantId: string) => `crm_rules:${tenantId}`;

export function cleanRules(r: Partial<LeadRules> | null | undefined): LeadRules {
  const int = (v: unknown, min: number, max: number, d: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: r?.enabled !== false,
    hotSearches: int(r?.hotSearches, 2, 50, DEFAULT_RULES.hotSearches),
    hotDays: int(r?.hotDays, 1, 60, DEFAULT_RULES.hotDays),
    followUpHours: int(r?.followUpHours, 1, 720, DEFAULT_RULES.followUpHours),
    autoAssign: r?.autoAssign !== false,
    ...(r?.updatedAt ? { updatedAt: r.updatedAt } : {}),
    ...(r?.updatedBy !== undefined ? { updatedBy: r.updatedBy ?? null } : {}),
  };
}

export async function getLeadRules(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<LeadRules> {
  try { return cleanRules(await env.TENANT_CACHE_KV.get(rulesKey(tenantId), "json") as Partial<LeadRules> | null); }
  catch { return { ...DEFAULT_RULES }; }
}
export async function saveLeadRules(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, r: Partial<LeadRules>, by: string | null) {
  const out = cleanRules({ ...r, updatedAt: new Date().toISOString(), updatedBy: by });
  await env.TENANT_CACHE_KV.put(rulesKey(tenantId), JSON.stringify(out));
  return out;
}

// ── Customer numbers ────────────────────────────────────────────────────────────────────────────

/** Gives every customer account without a number the next numbers, oldest account first. Safe to repeat. */
export async function ensureCustomerNumbers(db: Db, tenantId?: string) {
  await db.run(sql`
    INSERT OR IGNORE INTO customer_numbers (user_id, tenant_id, customer_no, created_at)
    SELECT u.id, u.tenant_id,
      COALESCE((SELECT MAX(c.customer_no) FROM customer_numbers c WHERE c.tenant_id = u.tenant_id), ${CUSTOMER_NO_START})
        + ROW_NUMBER() OVER (PARTITION BY u.tenant_id ORDER BY u.created_at, u.id),
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM users u
    WHERE u.role = 'CUSTOMER' ${tenantId ? sql`AND u.tenant_id = ${tenantId}` : sql``}
      AND NOT EXISTS (SELECT 1 FROM customer_numbers c WHERE c.user_id = u.id)`);
}

// ── Shared SQL ──────────────────────────────────────────────────────────────────────────────────

/** A booking with a successful payment (same definition as the analytics reports). */
export const PAID_BOOKING = (b: string) => sql.raw(`(${b}.status IN ('CONFIRMED','TICKETED','REISSUED','CANCELLED','REFUND_PENDING','REFUNDED')
  AND EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = ${b}.id AND p.status IN ('SUCCESS','PARTIAL_REFUND','REFUNDED')))`);

const iso = (ms: number) => new Date(ms).toISOString();
const newId = () => crypto.randomUUID();

export async function addActivity(db: Db, a: { tenantId: string; leadId: string; staffId?: string | null; kind: ActivityKind; text?: string | null; fromStatus?: string | null; toStatus?: string | null; at?: string }) {
  await db.run(sql`INSERT INTO lead_activities (id, tenant_id, lead_id, staff_id, kind, text, from_status, to_status, created_at)
    VALUES (${newId()}, ${a.tenantId}, ${a.leadId}, ${a.staffId ?? null}, ${a.kind}, ${a.text ?? null}, ${a.fromStatus ?? null}, ${a.toStatus ?? null},
      ${a.at ?? new Date().toISOString()})`);
}

// ── Hourly rules ────────────────────────────────────────────────────────────────────────────────

interface Candidate {
  user_id: string; name: string | null; phone: string | null; email: string | null;
  origin: string; destination: string; departure_date: string; searches: number; first_seen: string; last_seen: string;
  lowest_fare: number | null; currency: string | null; booked_after: number;
}
interface LeadRow { id: string; user_id: string | null; status: string; closed_at: string | null; last_search_at: string | null }

export interface RuleResult { tenantId: string; created: number; hot: number; reopened: number; booked: number; assigned: number; updated: number }

const MAX_PER_RUN = 500;

/** Rules A, B, D and E for one tenant. `now` is injectable for tests. */
export async function runLeadRulesForTenant(db: Db, tenantId: string, rules: LeadRules, now = Date.now()): Promise<RuleResult> {
  const out: RuleResult = { tenantId, created: 0, hot: 0, reopened: 0, booked: 0, assigned: 0, updated: 0 };
  if (!rules.enabled) return out;
  await ensureCustomerNumbers(db, tenantId);
  const since = iso(now - rules.hotDays * 86_400_000);
  const quietBefore = iso(now - rules.followUpHours * 3_600_000);
  const nowIso = iso(now);

  // Each signed-in customer's most-searched route + travel date in the window (future travel dates only).
  const candidates = await db.all<Candidate>(sql`
    WITH s AS (
      SELECT user_id, origin, destination, departure_date, SUM(repeat_count) AS searches,
        MIN(first_seen_at) AS first_seen, MAX(last_seen_at) AS last_seen, MIN(lowest_fare) AS lowest_fare, MAX(currency) AS currency
      FROM search_events
      WHERE tenant_id = ${tenantId} AND user_id IS NOT NULL AND outcome = 'RESULTS' AND last_seen_at >= ${since}
        AND departure_date >= date(${nowIso})
      GROUP BY user_id, origin, destination, departure_date
    ),
    ranked AS (SELECT s.*, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY searches DESC, last_seen DESC) AS rn FROM s)
    SELECT r.user_id, u.name, u.phone, u.email, r.origin, r.destination, r.departure_date, r.searches, r.first_seen, r.last_seen,
      r.lowest_fare, r.currency,
      EXISTS (SELECT 1 FROM bookings b WHERE b.tenant_id = ${tenantId} AND b.user_id = r.user_id AND ${PAID_BOOKING("b")}
        AND b.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', r.first_seen, '-1 hour')) AS booked_after
    FROM ranked r JOIN users u ON u.id = r.user_id AND u.role = 'CUSTOMER'
    WHERE r.rn = 1
    ORDER BY r.last_seen DESC
    LIMIT ${MAX_PER_RUN}`);

  const existing = new Map<string, LeadRow>();
  if (candidates.length) {
    const rows = await db.all<LeadRow>(sql`SELECT id, user_id, status, closed_at, last_search_at FROM leads
      WHERE tenant_id = ${tenantId} AND user_id IN (${sql.join(candidates.map((c) => sql`${c.user_id}`), sql`, `)})`);
    for (const r of rows) if (r.user_id) existing.set(r.user_id, r);
  }

  for (const c of candidates) {
    if (Number(c.booked_after)) continue;   // they paid for a booking after these searches: Rule D handles the lead
    const hot = Number(c.searches) >= rules.hotSearches;
    const quiet = c.last_seen <= quietBefore;
    const lead = existing.get(c.user_id);
    const route = sql`origin = ${c.origin}, destination = ${c.destination}, departure_date = ${c.departure_date},
      searches = ${Number(c.searches)}, last_search_at = ${c.last_seen}, lowest_fare = ${c.lowest_fare}, currency = ${c.currency}`;
    const routeText = `${c.origin} → ${c.destination} on ${c.departure_date}, searched ${c.searches} time${Number(c.searches) === 1 ? "" : "s"}`;

    if (!lead) {
      if (!hot && !quiet) continue;
      const id = newId();
      const status: LeadStatus = hot ? "HOT" : "NEW";
      await db.run(sql`INSERT OR IGNORE INTO leads (id, tenant_id, user_id, name, phone, email, status, origin, destination, departure_date,
          searches, last_search_at, lowest_fare, currency, follow_up_at, source, created_at, updated_at)
        VALUES (${id}, ${tenantId}, ${c.user_id}, ${c.name}, ${c.phone}, ${c.email}, ${status}, ${c.origin}, ${c.destination}, ${c.departure_date},
          ${Number(c.searches)}, ${c.last_seen}, ${c.lowest_fare}, ${c.currency}, ${nowIso}, 'AUTO', ${nowIso}, ${nowIso})`);
      await addActivity(db, { tenantId, leadId: id, kind: "CREATED", toStatus: status, at: nowIso,
        text: hot ? `Rule A: ${routeText} in ${rules.hotDays} days — Hot lead` : `Rule B: ${routeText}, no booking after ${rules.followUpHours} h — follow-up due` });
      out.created++; if (hot) out.hot++;
      continue;
    }

    const newSearch = !lead.last_search_at || c.last_seen > lead.last_search_at;
    if (!isOpenStatus(lead.status)) {
      // A closed lead (booked / not interested / lost) comes back when the customer searches again after it closed.
      if (!newSearch || !lead.closed_at || c.last_seen <= lead.closed_at || (!hot && !quiet)) continue;
      const status: LeadStatus = hot ? "HOT" : "NEW";
      await db.run(sql`UPDATE leads SET status = ${status}, ${route}, follow_up_at = ${nowIso}, closed_at = NULL, booking_id = NULL, updated_at = ${nowIso}
        WHERE id = ${lead.id}`);
      await addActivity(db, { tenantId, leadId: lead.id, kind: "STATUS", fromStatus: lead.status, toStatus: status, at: nowIso, text: `Searched again: ${routeText}` });
      out.reopened++; if (hot) out.hot++;
      continue;
    }
    if (!newSearch) continue;
    if (hot && (RAISE_TO_HOT as string[]).includes(lead.status)) {
      await db.run(sql`UPDATE leads SET status = 'HOT', ${route}, follow_up_at = COALESCE(follow_up_at, ${nowIso}), updated_at = ${nowIso} WHERE id = ${lead.id}`);
      await addActivity(db, { tenantId, leadId: lead.id, kind: "STATUS", fromStatus: lead.status, toStatus: "HOT", at: nowIso, text: `Rule A: ${routeText} in ${rules.hotDays} days` });
      out.hot++;
    } else {
      await db.run(sql`UPDATE leads SET ${route}, updated_at = ${nowIso} WHERE id = ${lead.id}`);
      out.updated++;
    }
  }

  // Rule D: open leads whose customer now has a paid booking (made after the lead, or for the lead's route + date).
  const booked = await db.all<{ id: string; status: string; booking_id: string }>(sql`
    SELECT * FROM (SELECT l.id, l.status, (
      SELECT b.id FROM bookings b WHERE b.tenant_id = l.tenant_id AND b.user_id = l.user_id AND ${PAID_BOOKING("b")}
        AND (b.created_at >= l.created_at OR (b.origin = l.origin AND b.destination = l.destination AND substr(b.departure_date, 1, 10) = l.departure_date
          AND b.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(l.last_search_at, l.created_at), '-7 days')))
      ORDER BY b.created_at DESC LIMIT 1) AS booking_id
    FROM leads l
    WHERE l.tenant_id = ${tenantId} AND l.user_id IS NOT NULL AND l.status IN (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)})
    ) WHERE booking_id IS NOT NULL
    LIMIT ${MAX_PER_RUN}`);
  for (const l of booked) {
    await db.run(sql`UPDATE leads SET status = 'BOOKED', booking_id = ${l.booking_id}, follow_up_at = NULL, closed_at = ${nowIso}, updated_at = ${nowIso} WHERE id = ${l.id}`);
    await addActivity(db, { tenantId, leadId: l.id, kind: "STATUS", fromStatus: l.status, toStatus: "BOOKED", at: nowIso, text: "Rule D: paid booking — follow-ups stopped" });
    out.booked++;
  }

  // Rule E: unassigned open leads → the active staff member with the fewest open leads.
  if (rules.autoAssign) out.assigned = await assignOpenLeads(db, tenantId, nowIso);
  return out;
}

/** Staff who can work leads: active STAFF with the "customers" section. */
export async function salesStaff(db: Db, tenantId: string) {
  return db.all<{ id: string; name: string | null; email: string | null; open: number }>(sql`
    SELECT u.id, u.name, u.email,
      (SELECT COUNT(*) FROM leads l WHERE l.tenant_id = u.tenant_id AND l.assigned_to = u.id
        AND l.status IN (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)})) AS open
    FROM users u
    WHERE u.tenant_id = ${tenantId} AND u.role = 'STAFF' AND u.is_active = 1
      AND EXISTS (SELECT 1 FROM json_each(u.admin_permissions) j WHERE j.value = 'customers')
    ORDER BY u.name`);
}

export async function assignOpenLeads(db: Db, tenantId: string, nowIso = new Date().toISOString()): Promise<number> {
  const staff = (await salesStaff(db, tenantId)).map((s) => ({ ...s, open: Number(s.open) }));
  if (!staff.length) return 0;
  const todo = await db.all<{ id: string }>(sql`SELECT id FROM leads WHERE tenant_id = ${tenantId} AND assigned_to IS NULL
    AND status IN (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)}) ORDER BY (status = 'HOT') DESC, created_at LIMIT ${MAX_PER_RUN}`);
  for (const l of todo) {
    staff.sort((a, b) => a.open - b.open || String(a.name ?? a.email).localeCompare(String(b.name ?? b.email)));
    const s = staff[0];
    await db.run(sql`UPDATE leads SET assigned_to = ${s.id}, updated_at = ${nowIso} WHERE id = ${l.id} AND assigned_to IS NULL`);
    await addActivity(db, { tenantId, leadId: l.id, kind: "ASSIGN", at: nowIso, text: `Rule E: assigned to ${s.name ?? s.email ?? "staff"}` });
    s.open++;
  }
  return todo.length;
}

/** Cron entry: every tenant that has customer accounts. */
export async function runLeadRules(env: Pick<Env, "TENANT_CACHE_KV">, db: Db, now = Date.now()) {
  const tenants = await db.all<{ tenant_id: string }>(sql`SELECT DISTINCT tenant_id FROM users WHERE role = 'CUSTOMER'`);
  const results: RuleResult[] = [];
  for (const t of tenants) {
    try { results.push(await runLeadRulesForTenant(db, t.tenant_id, await getLeadRules(env, t.tenant_id), now)); }
    catch (err) { console.error("[crm] rules failed for tenant", t.tenant_id, err); }
  }
  return results.filter((r) => r.created || r.hot || r.reopened || r.booked || r.assigned || r.updated);
}
