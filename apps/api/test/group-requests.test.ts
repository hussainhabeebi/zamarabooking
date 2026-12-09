// Group fare booking requests (lib/group-requests.ts): sheet group fares are requested, not paid online.
// SQLite with the repository's D1 migrations; WhatsApp is a fake fetch. No supplier calls, no payments.
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import * as schema from "@zamrabooking/db/schema";
import { groupFareRoutes } from "../src/routes/group-fares.js";
import { bookDirectRoutes } from "../src/routes/book.js";
import { flightSourcesAdminRoutes } from "../src/routes/admin/flight-sources.js";
import { groupRequestAlertParams, openGroupRequest } from "../src/lib/group-requests.js";
import { staffCanOpen } from "../src/lib/admin-access.js";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";

let pg: TestSql, db: any, env: any;
let sent: any[];
const T = "tenant-group-requests";
const KEY = "browser-key-0123456789abcdef";

function memoryKv(init: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async get(k: string, type?: string) { const v = store.get(k) ?? null; return v && type === "json" ? JSON.parse(v) : v; },
    async put(k: string, v: string) { store.set(k, v); },
    async delete(k: string) { store.delete(k); },
    async list() { return { keys: [], list_complete: true }; },
  };
}
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const rows = async (q: string, p: unknown[] = []) => (await pg.query<any>(q, p)).rows;

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'GR', 'gr')`, [T]);
});
beforeEach(async () => {
  await pg.exec(`DELETE FROM group_requests; DELETE FROM group_request_notes; DELETE FROM manual_fares; DELETE FROM bookings; DELETE FROM manual_fare_seat_holds; DELETE FROM whatsapp_logs; DELETE FROM audit_logs;`);
  env = {
    TENANT_CACHE_KV: memoryKv({
      [`admin_settings:${T}:integration:manual`]: { enabled: false, sheetUrl: "", autoSync: false, groupFares: true, groupAlertPhones: ["+919846606758"] },
      [`admin_settings:${T}:whatsapp`]: { enabled: true, provider: "WABA_DIRECT", cloud: { accessToken: "tok", phoneNumberId: "555" } },
    }),
    FARE_CACHE_KV: memoryKv(), SESSIONS_KV: memoryKv(), JWT_SECRET: "test-secret-group-requests", ENVIRONMENT: "test",
  };
  sent = [];
  let n = 0;
  globalThis.fetch = (async (_url: string, init: any) => { sent.push(JSON.parse(init.body)); return Response.json({ messages: [{ id: `wamid.${++n}` }] }); }) as any;
});

async function addFare(over: Record<string, unknown> = {}) {
  const [row] = await db.insert(schema.manualFares).values({
    tenantId: T, source: "GROUP_SHEET", travelDate: future(20), origin: "CCJ", destination: "AUH", airline: "6E", airlineName: "IndiGo",
    flightNumber: "6E1436", departureTime: "22:10", arrivalTime: "00:25", arrivalDayOffset: 1, cabinClass: "ECONOMY",
    adultFare: "22250", infantFare: "6300", currency: "INR", seatsAvailable: 9, seatsTotal: 9, checkedBaggage: "30 kg", cabinBaggage: "7 kg",
    isGroupFare: true, isPublished: true, title: "IndiGo group fare CCJ → AUH", minPax: 1, ...over,
  }).returning();
  return row as typeof schema.manualFares.$inferSelect;
}

function app(routes: Hono<any>, base: string, vars: Record<string, unknown> = {}) {
  const a = new Hono<any>();
  a.use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); for (const [k, v] of Object.entries(vars)) c.set(k, v); await next(); });
  a.route(base, routes);
  return (path: string, init?: RequestInit) => a.request(path, init, env, { waitUntil() {}, passThroughOnException() {} } as never);
}
const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const site = () => app(groupFareRoutes, "/api/group-fares");

test("opening BOOK GROUP FARE saves the request at once; opening again never makes a duplicate", async () => {
  const fare = await addFare();
  const call = site();
  const r1 = await (await call(`/api/group-fares/${fare.id}/request`, json({ adults: 2, infants: 1, browserKey: KEY }))).json() as any;
  assert.equal(r1.requestOnly, true);
  assert.equal(r1.request.status, "NEW");
  assert.match(r1.request.requestNo, /^GR\d+$/);
  let saved = await rows(`SELECT * FROM group_requests`);
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].origin, saved[0].destination, saved[0].flight_number, saved[0].departure_time, saved[0].checked_baggage, saved[0].adults, saved[0].infants],
    ["CCJ", "AUH", "6E1436", "22:10", "30 kg", 2, 1]);
  assert.equal(Number(saved[0].fare_total), 2 * 22250 + 6300);
  // Same browser opens it again with 3 adults: same request, updated party.
  const r2 = await (await call(`/api/group-fares/${fare.id}/request`, json({ adults: 3, browserKey: KEY }))).json() as any;
  assert.equal(r2.request.id, r1.request.id);
  saved = await rows(`SELECT * FROM group_requests`);
  assert.equal(saved.length, 1); assert.equal(saved[0].adults, 3);
  // Another browser: its own request. No key: refused (nothing saved).
  await call(`/api/group-fares/${fare.id}/request`, json({ adults: 1, browserKey: "another-browser-key-0000000" }));
  assert.equal((await call(`/api/group-fares/${fare.id}/request`, json({ adults: 1 }))).status, 400);
  assert.equal((await rows(`SELECT count(*) AS n FROM group_requests`))[0].n, 2);
});

test("signed-in customer: their account's name and number are saved; reopening reuses the request", async () => {
  const fare = await addFare();
  await pg.query(`INSERT INTO users (id, tenant_id, email, phone, name, role) VALUES ('cust-1', $1, 'asha@example.com', '+919800000001', 'Asha K', 'CUSTOMER')`, [T]);
  const a = await openGroupRequest(db, T, fare, { userId: "cust-1", browserKey: null, pax: { adults: 1, children: 0, infants: 0 }, fareTotal: 22250 });
  const b = await openGroupRequest(db, T, fare, { userId: "cust-1", browserKey: KEY, pax: { adults: 2, children: 0, infants: 0 }, fareTotal: 44500 });
  assert.equal(a.id, b.id);
  assert.deepEqual([b.name, b.phone, b.email, b.adults], ["Asha K", "+919800000001", "asha@example.com", 2]);
});

test("REQUEST FOR BOOKING: the same request becomes SUBMITTED, staff get one WhatsApp with customer and flight", async () => {
  const fare = await addFare();
  const call = site();
  const { request } = await (await call(`/api/group-fares/${fare.id}/request`, json({ adults: 2, browserKey: KEY }))).json() as any;
  // Needs a name and a valid WhatsApp number; another browser can't submit it.
  assert.equal((await call(`/api/group-fares/requests/${request.id}/submit`, json({ name: "R", phone: "123", browserKey: KEY }))).status, 400);
  assert.equal((await call(`/api/group-fares/requests/${request.id}/submit`, json({ name: "Rafi", phone: "9847012345", browserKey: "another-browser-key-0000000" }))).status, 404);
  const res = await call(`/api/group-fares/requests/${request.id}/submit`, json({ name: "Rafi M", phone: "98470 12345", browserKey: KEY }));
  const d = await res.json() as any;
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.equal(d.request.status, "SUBMITTED");
  const saved = await rows(`SELECT * FROM group_requests`);
  assert.equal(saved.length, 1);   // no new request
  assert.deepEqual([saved[0].id, saved[0].status, saved[0].name, saved[0].phone], [request.id, "SUBMITTED", "Rafi M", "+919847012345"]);
  assert.ok(saved[0].alert_sent_at);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "919846606758");
  assert.equal(sent[0].template.name, "zamra_group_request_alert");
  const params = sent[0].template.components[0].parameters.map((p: any) => p.text);
  assert.equal(params[0], "CCJ → AUH");
  assert.match(params[1], /22:10 → 00:25 \(\+1\)/);
  assert.equal(params[2], "IndiGo 6E1436");
  assert.equal(params[3], "2 adults");
  assert.equal(params[4], "Rafi M, +919847012345");
  assert.match(params[5], /44,500/);
  assert.equal(params[6], "30 kg check-in + 7 kg cabin");
  assert.equal(params[7], request.requestNo);
  // Clicking again: same request, no second alert.
  const again = await (await call(`/api/group-fares/requests/${request.id}/submit`, json({ name: "Rafi M", phone: "9847012345", browserKey: KEY }))).json() as any;
  assert.equal(again.alreadySubmitted, true);
  assert.equal(sent.length, 1);
  // Opening the fare again shows it as submitted (party not changed after submitting).
  const reopened = await (await call(`/api/group-fares/${fare.id}/request`, json({ adults: 5, browserKey: KEY }))).json() as any;
  assert.deepEqual([reopened.request.id, reopened.request.status, reopened.request.adults], [request.id, "SUBMITTED", 2]);
  const notes = await rows(`SELECT kind, to_status, text FROM group_request_notes`);
  assert.deepEqual([notes[0].kind, notes[0].to_status], ["SYSTEM", "SUBMITTED"]);
  assert.match(notes[0].text, /sent to 1 of 1/);
});

test("other fares are not requests; sheet fares can't be booked or paid online", async () => {
  const call = site();
  const adminFare = await addFare({ source: "ADMIN", flightNumber: "6E9001" });
  assert.deepEqual(await (await call(`/api/group-fares/${adminFare.id}/request`, json({ adults: 1, browserKey: KEY }))).json(), { requestOnly: false });
  const off = await addFare({ isPublished: false, flightNumber: "6E9002" });
  assert.equal((await call(`/api/group-fares/${off.id}/request`, json({ adults: 1, browserKey: KEY }))).status, 404);
  assert.equal((await rows(`SELECT count(*) AS n FROM group_requests`))[0].n, 0);
  // The public fare says so, for the website.
  const sheet = await addFare({ flightNumber: "6E9003" });
  const detail = await (await call(`/api/group-fares/${sheet.id}`)).json() as any;
  assert.equal(detail.fare.requestOnly, true);
  // Checkout refuses it: no booking, no seats held.
  const book = app(bookDirectRoutes, "/api/book");
  const res = await book("/api/book", json({
    fareId: sheet.id, supplier: "MANUAL", passengers: [{ type: "ADULT", firstName: "Alex", lastName: "Traveller", gender: "M" }],
    contactEmail: "guest@example.com", contactPhone: "+919999999999", origin: "CCJ", destination: "AUH", departureDate: future(20), totalFare: 1, currency: "INR",
  }));
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as any).errorCode, "GROUP_FARE_REQUEST_ONLY");
  assert.equal((await rows(`SELECT count(*) AS n FROM bookings`))[0].n, 0);
  assert.equal(Number((await rows(`SELECT seats_available AS s FROM manual_fares WHERE id = $1`, [sheet.id]))[0].s), 9);
});

test("Admin → Group requests: list, search, status, follow-up and notes, audited; staff need Manual fares", async () => {
  const fare = await addFare();
  const call = site();
  const { request } = await (await call(`/api/group-fares/${fare.id}/request`, json({ adults: 1, browserKey: KEY }))).json() as any;
  await call(`/api/group-fares/requests/${request.id}/submit`, json({ name: "Rafi M", phone: "+91 98470 12345", browserKey: KEY }));
  await call(`/api/group-fares/${fare.id}/request`, json({ adults: 1, browserKey: "another-browser-key-0000000" }));   // opened, not submitted
  await pg.query(`INSERT INTO users (id, tenant_id, email, name, role) VALUES ('staff-1', $1, 'staff@example.com', 'Nisha', 'STAFF')`, [T]);
  const admin = app(flightSourcesAdminRoutes, "/fs", { userId: "staff-1", userRole: "STAFF" });
  let list = await (await admin("/fs/group-requests")).json() as any;
  assert.equal(list.total, 2);
  assert.equal(list.requests[0].status, "SUBMITTED");   // submitted first
  assert.deepEqual([list.requests[0].name, list.requests[0].phone, list.requests[0].flightNumber, list.requests[0].travelDate], ["Rafi M", "+919847012345", "6E1436", future(20)]);
  assert.equal(list.counts.NEW, 1);
  assert.equal((await (await admin("/fs/group-requests?status=OPEN")).json() as any).total, 1);
  assert.equal((await (await admin("/fs/group-requests?q=98470")).json() as any).total, 1);
  assert.equal((await (await admin(`/fs/group-requests?q=${request.requestNo}`)).json() as any).total, 1);
  // Contacted + a call note + follow-up date.
  const patch = (body: unknown) => admin(`/fs/group-requests/${request.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  let d = await (await patch({ status: "CONTACTED", note: "Called, will pay by UPI tomorrow", kind: "CALL", followUpAt: future(1) })).json() as any;
  assert.deepEqual([d.request.status, d.request.followUpAt], ["CONTACTED", future(1)]);
  assert.deepEqual([d.notes[0].kind, d.notes[0].fromStatus, d.notes[0].toStatus, d.notes[0].staff], ["CALL", "SUBMITTED", "CONTACTED", "Nisha"]);
  assert.match(d.notes[0].text, /UPI tomorrow.*Follow up on/);
  d = await (await patch({ status: "CONFIRMED" })).json() as any;
  assert.equal(d.request.status, "CONFIRMED");
  assert.equal((await patch({ status: "PAID" })).status, 400);
  assert.equal((await rows(`SELECT count(*) AS n FROM audit_logs WHERE action = 'GROUP_REQUEST_UPDATED'`))[0].n, 2);
  // Confirmed requests are no longer "open": opening the fare again starts a new one.
  const fresh = await (await call(`/api/group-fares/${fare.id}/request`, json({ adults: 1, browserKey: KEY }))).json() as any;
  assert.notEqual(fresh.request.id, request.id);
  assert.equal(staffCanOpen("/api/admin/flight-sources/group-requests", ["manual_fares"]), true);
  assert.equal(staffCanOpen("/api/admin/flight-sources/group-requests", ["bookings"]), false);
});

test("alert text parameters: children / infants, no customer number for guests", () => {
  const p = groupRequestAlertParams({ origin: "COK", destination: "JED", travelDate: "2026-12-20", airline: "SV", airlineName: "Saudia", flightNumber: "SV783",
    departureTime: "11:30", arrivalTime: "15:25", arrivalDayOffset: 0, adults: 2, children: 1, infants: 1, name: "A", phone: "+911", checkedBaggage: null, cabinBaggage: null,
    fareTotal: "90000", currency: "INR", requestNo: 1005 } as any, 10042);
  assert.equal(p[3], "2 adults, 1 child, 1 infant");
  assert.equal(p[4], "A, +911, ZB10042");
  assert.equal(p[6], "As per airline");
  assert.equal(p[7], "GR1005");
});
