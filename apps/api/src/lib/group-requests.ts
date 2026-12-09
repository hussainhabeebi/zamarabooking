// Group fare booking requests (docs/group-requests.md).
//
// Group fares from the client's Google Sheet (manual_fares.source = GROUP_SHEET) are not paid online:
//   1. BOOK GROUP FARE opens the booking page, which calls POST /api/group-fares/:id/request. A request
//      is saved straight away (status NEW) with the customer (when signed in), flight, baggage, fare and
//      travellers. Opening the page again (same customer, or same browser for guests) reuses it.
//   2. REQUEST FOR BOOKING (POST /api/group-fares/requests/:id/submit) adds the name + WhatsApp number,
//      marks the same request SUBMITTED and sends staff a WhatsApp alert (once per request).
//   3. Staff follow up in Admin → Manual fares → Group requests: status, contact, notes, follow-up date.
// Checkout refuses these fares (routes/book.ts): no payment, staff collect it directly.

import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "@zamrabooking/db";
import { customerNumbers, groupRequestNotes, groupRequests, manualFares, users } from "@zamrabooking/db/schema";
import type { Env } from "../types.js";
import { getManualSettings } from "./flight-sources.js";
import { normalizeWaPhone } from "./whatsapp-cloud.js";
import { money, sendCustomerWhatsApp } from "./customer-notify.js";
import { customerCode, ensureCustomerNumbers } from "./crm.js";

export const GROUP_REQUEST_STATUSES = [
  { key: "NEW",            label: "Opened (not submitted)" },
  { key: "SUBMITTED",      label: "Submitted" },
  { key: "CONTACTED",      label: "Contacted" },
  { key: "FOLLOW_UP",      label: "Follow-up" },
  { key: "CONFIRMED",      label: "Confirmed (payment received)" },
  { key: "TICKETED",       label: "Ticketed" },
  { key: "NOT_INTERESTED", label: "Not interested" },
  { key: "CANCELLED",      label: "Cancelled" },
] as const;
export type GroupRequestStatus = (typeof GROUP_REQUEST_STATUSES)[number]["key"];
export const GROUP_REQUEST_STATUS_KEYS = GROUP_REQUEST_STATUSES.map((s) => s.key) as [GroupRequestStatus, ...GroupRequestStatus[]];
/** Still being worked on: opening the fare again reuses the request instead of creating another. */
export const OPEN_STATUSES: GroupRequestStatus[] = ["NEW", "SUBMITTED", "CONTACTED", "FOLLOW_UP"];
export const NOTE_KINDS = ["NOTE", "CALL", "WHATSAPP"] as const;

const REQUEST_NO_START = 1000;
export const requestCode = (no: number) => `GR${no}`;

type Fare = typeof manualFares.$inferSelect;
type Request = typeof groupRequests.$inferSelect;
export interface Pax { adults: number; children: number; infants: number }

/** Sheet group fares are requested, not paid online. */
export const isRequestOnlyFare = (f: Pick<Fare, "source" | "isGroupFare">) => f.source === "GROUP_SHEET" && f.isGroupFare;

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

/** What the customer's page shows (no internal fields). */
export function publicRequest(r: Request) {
  return {
    id: r.id, requestNo: requestCode(r.requestNo), status: r.status, submitted: r.status !== "NEW",
    name: r.name, phone: r.phone, adults: r.adults, children: r.children, infants: r.infants,
    fareTotal: r.fareTotal === null ? null : Number(r.fareTotal), currency: r.currency,
  };
}

/**
 * The customer opened BOOK GROUP FARE: their open request for this fare (signed in: by account; guest: by
 * this browser's key), updated with the party and price shown now, or a new one. Never two open requests
 * for the same customer and fare.
 */
export async function openGroupRequest(db: Db, tenantId: string, fare: Fare, p: { userId: string | null; browserKey: string | null; pax: Pax; fareTotal: number | null }) {
  const owner: SQL | null = p.userId ? eq(groupRequests.userId, p.userId) : p.browserKey ? and(sql`${groupRequests.userId} IS NULL`, eq(groupRequests.visitorId, p.browserKey))! : null;
  const now = new Date();
  const snapshot = {
    origin: fare.origin, destination: fare.destination, travelDate: fare.travelDate,
    airline: fare.airline, airlineName: fare.airlineName || fare.airline, flightNumber: fare.flightNumber,
    departureTime: fare.departureTime, arrivalTime: fare.arrivalTime, arrivalDayOffset: fare.arrivalDayOffset ?? 0,
    checkedBaggage: fare.checkedBaggage, cabinBaggage: fare.cabinBaggage,
    adults: p.pax.adults, children: p.pax.children, infants: p.pax.infants,
    fareTotal: p.fareTotal === null ? null : String(p.fareTotal), currency: "INR", updatedAt: now,
  };
  if (owner) {
    const [open] = await db.select().from(groupRequests).where(and(eq(groupRequests.tenantId, tenantId), eq(groupRequests.manualFareId, fare.id),
      inArray(groupRequests.status, OPEN_STATUSES), owner)).orderBy(desc(groupRequests.createdAt)).limit(1);
    if (open) {
      // Not submitted yet: follows what the customer sees now. Submitted: staff have it as sent.
      if (open.status === "NEW") {
        await db.update(groupRequests).set(snapshot).where(eq(groupRequests.id, open.id));
        return { ...open, ...snapshot };
      }
      return open;
    }
  }
  const account = p.userId
    ? (await db.select({ name: users.name, phone: users.phone, email: users.email }).from(users).where(and(eq(users.id, p.userId), eq(users.tenantId, tenantId))).limit(1))[0]
    : undefined;
  for (let attempt = 0; ; attempt++) {
    const [{ next }] = await db.all<{ next: number }>(sql`SELECT COALESCE(MAX(request_no), ${REQUEST_NO_START}) + 1 AS next FROM group_requests WHERE tenant_id = ${tenantId}`);
    const row = {
      id: crypto.randomUUID(), tenantId, requestNo: Number(next), manualFareId: fare.id,
      userId: p.userId, visitorId: p.userId ? null : p.browserKey,
      name: account?.name ?? null, phone: account?.phone ?? null, email: account?.email ?? null,
      status: "NEW", createdAt: now, ...snapshot,
    };
    try {
      await db.insert(groupRequests).values(row);
      return (await db.select().from(groupRequests).where(eq(groupRequests.id, row.id)).limit(1))[0];
    } catch (err) {
      if (attempt >= 4 || !/UNIQUE/i.test(String((err as Error)?.message ?? err))) throw err;   // two at once: next number
    }
  }
}

export type SubmitResult =
  | { ok: true; request: Request; alerted: number; alreadySubmitted: boolean }
  | { ok: false; status: 400 | 404 | 409; error: string };

/**
 * REQUEST FOR BOOKING: the same request becomes SUBMITTED (no new row) and staff get one WhatsApp alert.
 * Clicking again changes nothing and sends nothing more.
 */
export async function submitGroupRequest(env: Env, db: Db, tenantId: string, id: string,
  p: { userId: string | null; browserKey: string | null; name: unknown; phone: unknown; email?: unknown }): Promise<SubmitResult> {
  const [r] = await db.select().from(groupRequests).where(and(eq(groupRequests.id, id), eq(groupRequests.tenantId, tenantId))).limit(1);
  const mine = r && (r.userId ? r.userId === p.userId : !!p.browserKey && r.visitorId === p.browserKey);
  if (!r || !mine) return { ok: false, status: 404, error: "We couldn't find this request. Please open the group fare again." };
  if (r.status !== "NEW") return { ok: true, request: r, alerted: 0, alreadySubmitted: true };

  const name = clean(p.name, 80);
  if (name.length < 2) return { ok: false, status: 400, error: "Please enter your name." };
  const phoneDigits = normalizeWaPhone(clean(p.phone, 30));
  if (!phoneDigits) return { ok: false, status: 400, error: "Please enter a valid WhatsApp number with country code, e.g. +91 98765 43210." };
  const email = clean(p.email, 120) || r.email;
  const now = new Date();
  // Only the first click wins (status still NEW): a double click can't alert twice.
  const changed = await db.update(groupRequests).set({ name, phone: `+${phoneDigits}`, email: email || null, status: "SUBMITTED", submittedAt: now, updatedAt: now })
    .where(and(eq(groupRequests.id, r.id), eq(groupRequests.status, "NEW"))).returning({ id: groupRequests.id });
  const [fresh] = await db.select().from(groupRequests).where(eq(groupRequests.id, r.id)).limit(1);
  if (!changed.length) return { ok: true, request: fresh, alerted: 0, alreadySubmitted: true };

  const phones = (await getManualSettings(env, tenantId)).groupAlertPhones ?? [];
  const alerted = await sendGroupRequestAlert(env, db, fresh, phones);
  if (alerted) await db.update(groupRequests).set({ alertSentAt: new Date() }).where(eq(groupRequests.id, r.id));
  await addRequestNote(db, { tenantId, requestId: r.id, kind: "SYSTEM", fromStatus: "NEW", toStatus: "SUBMITTED",
    text: phones.length ? `Customer clicked REQUEST FOR BOOKING. WhatsApp alert sent to ${alerted} of ${phones.length} staff number(s).` : "Customer clicked REQUEST FOR BOOKING. No staff WhatsApp number is set (Manual fares → WhatsApp alerts for group bookings)." });
  return { ok: true, request: { ...fresh, alertSentAt: alerted ? new Date() : fresh.alertSentAt }, alerted, alreadySubmitted: false };
}

const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Body parameters of zamra_group_request_alert, in order. */
export function groupRequestAlertParams(r: Request, customerNo: number | null) {
  const flight = [r.airlineName || r.airline, r.flightNumber].filter(Boolean).join(" ") || "-";
  const time = [r.departureTime, r.arrivalTime].filter(Boolean).join(" → ") + (r.arrivalDayOffset ? ` (+${r.arrivalDayOffset})` : "");
  const pax = [`${r.adults} adult${r.adults === 1 ? "" : "s"}`, r.children ? `${r.children} child${r.children === 1 ? "" : "ren"}` : "", r.infants ? `${r.infants} infant${r.infants === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
  const customer = [r.name, r.phone, customerCode(customerNo)].filter(Boolean).join(", ") || "-";
  const baggage = [r.checkedBaggage && `${r.checkedBaggage} check-in`, r.cabinBaggage && `${r.cabinBaggage} cabin`].filter(Boolean).join(" + ") || "As per airline";
  const fare = r.fareTotal === null ? "-" : money(Number(r.fareTotal), r.currency);
  return [`${r.origin} → ${r.destination}`, `${dayLabel(r.travelDate)}${time ? ` ${time}` : ""}`, flight, pax, customer, fare, baggage, requestCode(r.requestNo)]
    .map((v) => v.replace(/[\n\t]+/g, " ").replace(/ {4,}/g, "   "));
}

export async function sendGroupRequestAlert(env: Env, db: Db, r: Request, phones: string[]) {
  if (!phones.length) return 0;
  let customerNo: number | null = null;
  if (r.userId) {
    await ensureCustomerNumbers(db, r.tenantId).catch(() => {});
    customerNo = (await db.select({ no: customerNumbers.customerNo }).from(customerNumbers).where(eq(customerNumbers.userId, r.userId)).limit(1))[0]?.no ?? null;
  }
  const params = groupRequestAlertParams(r, customerNo);
  let sent = 0;
  for (const phone of phones) {
    const res = await sendCustomerWhatsApp(env, db, r.tenantId, {
      phone, category: "staff", onceKey: `group-request:${r.id}:${phone}`,
      text: `📝 *Group fare booking request* ${params[7]}\n${params[0]} on ${params[1]}\nFlight: ${params[2]}\nTravellers: ${params[3]}\nCustomer: ${params[4]}\nFare: ${params[5]}\nBaggage: ${params[6]}\nContact the customer and follow up in Admin → Manual fares → Group requests.`,
      template: { key: "group_request_alert", bodyParams: params },
    });
    if (res.ok && !res.skipped) sent++;
  }
  return sent;
}

export async function addRequestNote(db: Db, n: { tenantId: string; requestId: string; staffId?: string | null; kind: string; text?: string | null; fromStatus?: string | null; toStatus?: string | null }) {
  await db.insert(groupRequestNotes).values({ id: crypto.randomUUID(), tenantId: n.tenantId, requestId: n.requestId, staffId: n.staffId ?? null,
    kind: n.kind, text: n.text ?? null, fromStatus: n.fromStatus ?? null, toStatus: n.toStatus ?? null });
}

// ── Admin ─────────────────────────────────────────────────────────────────────────────────────

export interface RequestFilters { status?: string; q?: string; from?: string; to?: string; travelFrom?: string; travelTo?: string; page?: number }

export async function listGroupRequests(db: Db, tenantId: string, f: RequestFilters) {
  await ensureCustomerNumbers(db, tenantId).catch(() => {});
  const where: SQL[] = [sql`r.tenant_id = ${tenantId}`];
  if (f.status === "OPEN") where.push(sql`r.status IN ('SUBMITTED','CONTACTED','FOLLOW_UP')`);
  else if (f.status && f.status !== "ALL") where.push(sql`r.status = ${f.status}`);
  if (f.from) where.push(sql`r.created_at >= ${`${f.from}T00:00:00`}`);
  if (f.to) where.push(sql`r.created_at < ${`${f.to}T23:59:59.999`}`);
  if (f.travelFrom) where.push(sql`r.travel_date >= ${f.travelFrom}`);
  if (f.travelTo) where.push(sql`r.travel_date <= ${f.travelTo}`);
  const q = (f.q ?? "").trim();
  if (q) {
    const like = `%${q.toLowerCase()}%`;
    const digits = q.replace(/\D/g, "");
    const no = /^gr\s*\d+$/i.test(q) ? Number(digits) : null;
    const cust = /^zb\s*\d+$/i.test(q) ? Number(digits) : null;
    where.push(sql`(LOWER(COALESCE(r.name,'')) LIKE ${like} OR LOWER(COALESCE(r.email,'')) LIKE ${like}
      OR (${digits.length >= 4 ? 1 : 0} = 1 AND REPLACE(COALESCE(r.phone,''), '+', '') LIKE ${`%${digits}%`})
      OR LOWER(r.origin || '-' || r.destination) LIKE ${like} OR LOWER(COALESCE(r.flight_number,'')) LIKE ${`%${q.toLowerCase().replace(/\s+/g, "")}%`}
      OR r.request_no = ${no ?? -1} OR cn.customer_no = ${cust ?? -1})`);
  }
  const page = Math.max(1, f.page ?? 1), size = 50;
  const cond = sql.join(where, sql` AND `);
  const rows = await db.all<Record<string, any>>(sql`SELECT r.*, cn.customer_no,
      (SELECT COUNT(*) FROM group_request_notes n WHERE n.request_id = r.id AND n.kind <> 'SYSTEM') AS notes
    FROM group_requests r LEFT JOIN customer_numbers cn ON cn.user_id = r.user_id
    WHERE ${cond} ORDER BY CASE r.status WHEN 'SUBMITTED' THEN 0 WHEN 'FOLLOW_UP' THEN 1 WHEN 'CONTACTED' THEN 2 ELSE 3 END, r.created_at DESC
    LIMIT ${size} OFFSET ${(page - 1) * size}`);
  const [{ total }] = await db.all<{ total: number }>(sql`SELECT COUNT(*) AS total FROM group_requests r LEFT JOIN customer_numbers cn ON cn.user_id = r.user_id WHERE ${cond}`);
  const counts = await db.all<{ status: string; n: number }>(sql`SELECT status, COUNT(*) AS n FROM group_requests WHERE tenant_id = ${tenantId} GROUP BY status`);
  return { requests: rows.map(adminRow), total: Number(total), page, pageSize: size, counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
}

function adminRow(r: Record<string, any>) {
  return {
    id: r.id, requestNo: requestCode(Number(r.request_no)), manualFareId: r.manual_fare_id,
    customerId: r.user_id, customerNo: customerCode(r.customer_no), name: r.name, phone: r.phone, email: r.email,
    origin: r.origin, destination: r.destination, travelDate: r.travel_date,
    airline: r.airline, airlineName: r.airline_name, flightNumber: r.flight_number,
    departureTime: r.departure_time, arrivalTime: r.arrival_time, arrivalDayOffset: Number(r.arrival_day_offset ?? 0),
    checkedBaggage: r.checked_baggage, cabinBaggage: r.cabin_baggage,
    adults: Number(r.adults), children: Number(r.children), infants: Number(r.infants),
    fareTotal: r.fare_total === null ? null : Number(r.fare_total), currency: r.currency,
    status: r.status, submittedAt: r.submitted_at, alertSentAt: r.alert_sent_at, followUpAt: r.follow_up_at,
    createdAt: r.created_at, updatedAt: r.updated_at, notes: Number(r.notes ?? 0),
  };
}

export async function getGroupRequest(db: Db, tenantId: string, id: string) {
  const rows = await db.all<Record<string, any>>(sql`SELECT r.*, cn.customer_no, 0 AS notes FROM group_requests r
    LEFT JOIN customer_numbers cn ON cn.user_id = r.user_id WHERE r.id = ${id} AND r.tenant_id = ${tenantId} LIMIT 1`);
  if (!rows.length) return null;
  const notes = await db.all<Record<string, any>>(sql`SELECT n.id, n.kind, n.text, n.from_status, n.to_status, n.created_at, u.name AS staff_name, u.email AS staff_email
    FROM group_request_notes n LEFT JOIN users u ON u.id = n.staff_id WHERE n.request_id = ${id} ORDER BY n.created_at DESC, n.rowid DESC`);
  return {
    request: adminRow(rows[0]),
    notes: notes.map((n) => ({ id: n.id, kind: n.kind, text: n.text, fromStatus: n.from_status, toStatus: n.to_status, createdAt: n.created_at, staff: n.staff_name || n.staff_email || null })),
  };
}

/** Staff update: status, follow-up date and/or a note, in one entry of the history. */
export async function updateGroupRequest(db: Db, tenantId: string, id: string, staffId: string | null,
  u: { status?: GroupRequestStatus; followUpAt?: string | null; note?: string; kind?: (typeof NOTE_KINDS)[number] }) {
  const [r] = await db.select().from(groupRequests).where(and(eq(groupRequests.id, id), eq(groupRequests.tenantId, tenantId))).limit(1);
  if (!r) return null;
  const statusChanged = !!u.status && u.status !== r.status;
  const followChanged = u.followUpAt !== undefined && u.followUpAt !== r.followUpAt;
  const note = clean(u.note, 2000);
  if (!statusChanged && !followChanged && !note) return { before: r, after: r, changed: false };
  const set = { ...(statusChanged ? { status: u.status } : {}), ...(followChanged ? { followUpAt: u.followUpAt } : {}), updatedAt: new Date() };
  await db.update(groupRequests).set(set).where(eq(groupRequests.id, id));
  const parts = [note, followChanged ? (u.followUpAt ? `Follow up on ${u.followUpAt}.` : "Follow-up date cleared.") : ""].filter(Boolean);
  await addRequestNote(db, { tenantId, requestId: id, staffId, kind: note ? (u.kind ?? "NOTE") : "STATUS", text: parts.join(" ") || null,
    fromStatus: statusChanged ? r.status : null, toStatus: statusChanged ? u.status! : null });
  return { before: r, after: { ...r, ...set }, changed: true };
}
