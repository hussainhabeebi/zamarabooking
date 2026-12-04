// Customers & leads (docs/crm.md): customer numbers, the hourly lead rules and the admin API.
// SQLite (node:sqlite behind a D1 stand-in) built from the repository's own migrations.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import {
  cleanRules, customerCode, DEFAULT_RULES, ensureCustomerNumbers, parseCustomerCode, runLeadRulesForTenant,
} from "../src/lib/crm.js";
import { activityAdminRoutes, customersAdminRoutes, leadsAdminRoutes } from "../src/routes/admin/customers.js";
import { sectionFor, staffCanOpen } from "../src/lib/admin-access.js";

const T = "crm-tenant";
let db: any, pg: TestSql;
const kv = () => { const m = new Map<string, string>(); return { async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } }; };
const env: any = { TENANT_CACHE_KV: kv(), SESSIONS_KV: kv(), JWT_SECRET: "s" };
let role = "SUPER_ADMIN", me = "admin-1";
const app = () => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", role); c.set("userId", me); await next(); })
  .route("/customers", customersAdminRoutes).route("/leads", leadsAdminRoutes).route("/activity", activityAdminRoutes);
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await app().request(path, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
  const t = await r.text(); let out: any = t; try { out = JSON.parse(t); } catch {}
  return { status: r.status, body: out };
};
const rows = (q: string, p: unknown[] = []) => pg.query(q, p).then((r: any) => r.rows ?? r);

const NOW = Date.parse("2026-12-04T10:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

async function user(id: string, name: string, phone: string, createdAt: string, roleName = "CUSTOMER", perms = "[]") {
  await pg.query(`INSERT INTO users (id, tenant_id, name, phone, role, created_at, admin_permissions) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, T, name, phone, roleName, createdAt, perms]);
}
let n = 0;
async function search(userId: string, o: { origin?: string; dest?: string; dep?: string; times?: number; at: string; outcome?: string }) {
  const id = `se-${++n}`;
  await pg.query(`INSERT INTO search_events (id, tenant_id, dedupe_key, user_id, trip_type, origin, destination, departure_date, adults, cabin_class, currency, outcome, result_count, lowest_fare, repeat_count, first_seen_at, last_seen_at)
    VALUES ($1, $2, $1, $3, 'ONEWAY', $4, $5, $6, 2, 'ECONOMY', 'INR', $7, 5, 20000, $8, $9, $9)`,
    [id, T, userId, o.origin ?? "CCJ", o.dest ?? "DXB", o.dep ?? "2026-12-20", o.outcome ?? "RESULTS", o.times ?? 1, o.at]);
}
async function booking(id: string, userId: string, at: string, paid: boolean) {
  await pg.query(`INSERT INTO bookings (id, tenant_id, user_id, channel, status, trip_type, cabin_class, origin, destination, departure_date, flight_data,
      adult_count, base_fare, taxes, markup, total_amount, currency, supplier, created_at)
    VALUES ($1, $2, $3, 'B2C_WEB', $4, 'ONEWAY', 'ECONOMY', 'CCJ', 'DXB', '2026-12-20T00:00:00Z', '{"airlineName":"Air India Express","flightNumber":"IX 345"}', 2, 18000, 0, 500, 18500, 'INR', 'AKBAR', $5)`,
    [id, T, userId, paid ? "TICKETED" : "PAYMENT_PENDING", at]);
  if (paid) await pg.query(`INSERT INTO payments (booking_id, gateway, amount, currency, status) VALUES ($1, 'PHONEPE', 18500, 'INR', 'SUCCESS')`, [id]);
}
const lead = async (userId: string) => (await rows(`SELECT * FROM leads WHERE user_id = $1`, [userId]))[0];

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'CRM', 'crm')`, [T]);
  await user("admin-1", "Owner", "+910000000001", hoursAgo(1000), "SUPER_ADMIN");
  await user("c-old", "Mohammed", "+919800000001", hoursAgo(900));
  await user("c-hot", "Ayesha", "+919800000002", hoursAgo(800));
  await user("c-quiet", "Rahul", "+919800000003", hoursAgo(700));
  await user("c-fresh", "Nisha", "+919800000004", hoursAgo(600));
  await user("c-paid", "Faisal", "+919800000005", hoursAgo(500));
  await user("c-unpaid", "Sana", "+919800000006", hoursAgo(400));
  await user("s-1", "Sales One", "+910000000011", hoursAgo(1000), "STAFF", '["customers"]');
  await user("s-2", "Sales Two", "+910000000012", hoursAgo(1000), "STAFF", '["customers"]');
  await user("s-3", "Bookings", "+910000000013", hoursAgo(1000), "STAFF", '["bookings"]');
});

test("customer codes", () => {
  assert.equal(customerCode(10001), "ZB10001");
  assert.equal(customerCode(null), null);
  assert.equal(parseCustomerCode("ZB10001"), 10001);
  assert.equal(parseCustomerCode(" zb-10002 "), 10002);
  assert.equal(parseCustomerCode("10003"), 10003);
  assert.equal(parseCustomerCode("Mohammed"), null);
  assert.deepEqual(cleanRules({ hotSearches: 1, hotDays: 999, followUpHours: "x" as any }), { ...DEFAULT_RULES, hotSearches: 2, hotDays: 60 });
});

test("customer numbers: oldest first from ZB10001, never changed, staff get none", async () => {
  await ensureCustomerNumbers(db, T);
  const nums = await rows(`SELECT user_id, customer_no FROM customer_numbers WHERE tenant_id = $1 ORDER BY customer_no`, [T]);
  assert.deepEqual(nums.map((r: any) => [r.user_id, r.customer_no]), [["c-old", 10001], ["c-hot", 10002], ["c-quiet", 10003], ["c-fresh", 10004], ["c-paid", 10005], ["c-unpaid", 10006]]);
  await user("c-new", "Zara", "+919800000007", hoursAgo(1));
  await ensureCustomerNumbers(db, T);
  await ensureCustomerNumbers(db, T);
  const again = await rows(`SELECT user_id, customer_no FROM customer_numbers WHERE tenant_id = $1 ORDER BY customer_no`, [T]);
  assert.equal(again.length, 7);
  assert.deepEqual(again.at(-1), { user_id: "c-new", customer_no: 10007 });
  assert.equal(again[0].customer_no, 10001);
});

test("rules A, B, D and E", async () => {
  await search("c-hot", { times: 3, at: hoursAgo(30) });
  await search("c-hot", { times: 2, at: hoursAgo(2) });                 // 5 searches of CCJ-DXB 20 Dec in 7 days → Hot
  await search("c-quiet", { origin: "COK", dest: "JED", at: hoursAgo(30) });  // one search, 30 h ago, no booking → New
  await search("c-fresh", { at: hoursAgo(2) });                         // searched 2 h ago → too early
  await search("c-paid", { at: hoursAgo(30) }); await booking("bk-paid", "c-paid", hoursAgo(29), true);     // paid → no lead
  await search("c-unpaid", { at: hoursAgo(30) }); await booking("bk-unpaid", "c-unpaid", hoursAgo(29), false); // unpaid checkout → still a lead
  await search("c-old", { at: hoursAgo(30), outcome: "NO_RESULTS" });   // no results → no lead
  await search("c-old", { at: hoursAgo(24 * 10) });                     // outside 7 days

  const r = await runLeadRulesForTenant(db, T, DEFAULT_RULES, NOW);
  assert.equal(r.created, 3);
  assert.equal(r.hot, 1);
  assert.equal(r.assigned, 3);
  assert.equal((await lead("c-hot")).status, "HOT");
  assert.equal((await lead("c-hot")).searches, 5);
  assert.equal((await lead("c-quiet")).status, "NEW");
  assert.equal((await lead("c-quiet")).origin, "COK");
  assert.equal((await lead("c-unpaid")).status, "NEW");
  for (const u of ["c-fresh", "c-paid", "c-old"]) assert.equal(await lead(u), undefined, u);
  // Rule E: shared out between the two sales staff (never the bookings-only staff member); the Hot lead first.
  const by = await rows(`SELECT assigned_to, COUNT(*) AS n FROM leads GROUP BY assigned_to ORDER BY assigned_to`);
  assert.deepEqual(by.map((x: any) => [x.assigned_to, Number(x.n)]), [["s-1", 2], ["s-2", 1]]);

  // Running again changes nothing.
  const again = await runLeadRulesForTenant(db, T, DEFAULT_RULES, NOW);
  assert.deepEqual([again.created, again.hot, again.booked, again.assigned], [0, 0, 0, 0]);

  // Rule D: the Hot customer pays → Booked, follow-up cleared.
  await booking("bk-hot", "c-hot", new Date(NOW + 60_000).toISOString(), true);
  const d = await runLeadRulesForTenant(db, T, DEFAULT_RULES, NOW + 3_600_000);
  assert.equal(d.booked, 1);
  const h = await lead("c-hot");
  assert.equal(h.status, "BOOKED"); assert.equal(h.booking_id, "bk-hot"); assert.equal(h.follow_up_at, null); assert.ok(h.closed_at);
  const hist = await rows(`SELECT kind, to_status FROM lead_activities WHERE lead_id = $1 ORDER BY created_at, rowid`, [h.id]);
  assert.deepEqual(hist.map((x: any) => x.kind), ["CREATED", "ASSIGN", "STATUS"]);

  // A closed lead comes back when the customer searches again later (and has not paid since).
  await pg.query(`UPDATE leads SET status = 'NOT_INTERESTED', closed_at = $1 WHERE user_id = 'c-quiet'`, [hoursAgo(-1)]);
  await search("c-quiet", { origin: "COK", dest: "JED", at: hoursAgo(-2) });
  const back = await runLeadRulesForTenant(db, T, DEFAULT_RULES, NOW + 30 * 3_600_000);
  assert.equal(back.reopened, 1);
  assert.equal((await lead("c-quiet")).status, "NEW");

  // Switched off: nothing runs.
  const off = await runLeadRulesForTenant(db, T, { ...DEFAULT_RULES, enabled: false }, NOW);
  assert.deepEqual(off, { tenantId: T, created: 0, hot: 0, reopened: 0, booked: 0, assigned: 0, updated: 0 });
});

test("admin API: customers list, profile, leads, history and permissions", async () => {
  role = "SUPER_ADMIN"; me = "admin-1";
  const list = await call("/customers?q=ZB10002");
  assert.equal(list.status, 200);
  assert.equal(list.body.customers.length, 1);
  assert.equal(list.body.customers[0].name, "Ayesha");
  assert.equal(list.body.customers[0].lead.status, "BOOKED");
  assert.equal((await call("/customers?q=9800000003")).body.customers[0].customerId, "ZB10003");

  const prof = await call("/customers/ZB10002");
  assert.equal(prof.status, 200);
  assert.equal(prof.body.customer.customerId, "ZB10002");
  assert.equal(prof.body.stats.searches, 5);
  assert.equal(prof.body.repeatedRoutes[0].searches, 5);
  assert.equal(prof.body.bookings[0].airline, "Air India Express");
  assert.equal(prof.body.bookings[0].flightNumber, "IX 345");
  assert.equal(prof.body.bookings[0].paid, true);
  assert.ok(prof.body.history.length >= 3);
  assert.equal((await call("/customers/ZB99999")).status, 404);

  const leads = await call("/leads?status=OPEN");
  assert.ok(leads.body.leads.every((l: any) => l.open));
  const id = leads.body.leads.find((l: any) => l.name === "Sana").id;

  const upd = await call(`/leads/${id}`, "PATCH", { status: "NEGOTIATION", followUpAt: "2026-12-06T09:00:00+05:30", note: "Wants ₹17,500" });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.lead.status, "NEGOTIATION");
  assert.equal(upd.body.lead.followUpAt, "2026-12-06T03:30:00.000Z");
  for (const k of ["FOLLOW_UP", "STATUS"]) assert.ok(upd.body.history.some((h: any) => h.kind === k), k);
  const call1 = await call(`/leads/${id}/activities`, "POST", { kind: "CALL", text: "No answer" });
  assert.equal(call1.status, 201);
  assert.ok(call1.body.history.some((h: any) => h.kind === "CALL" && h.by === "Owner"));
  assert.equal((await call(`/leads/${id}/activities`, "POST", { kind: "NOTE" })).status, 400);
  assert.equal((await call(`/leads/${id}`, "PATCH", { assignedTo: "c-old" })).status, 400);   // a customer can't be given leads

  // Manual lead: by phone for a walk-in without an account; a duplicate for an account with a lead is refused.
  const manual = await call("/leads", "POST", { name: "Walk-in", phone: "+91 90000 11111", origin: "cok", destination: "dxb", departureDate: "2027-01-10", note: "Called the office" });
  assert.equal(manual.status, 201);
  assert.equal(manual.body.lead.source, "MANUAL");
  assert.equal(manual.body.lead.origin, "COK");
  assert.equal((await call("/leads", "POST", { customer: "ZB10006" })).status, 409);

  const sum = await call("/leads/summary");
  assert.ok(sum.body.open >= 2);
  const rep = await call("/leads/report?from=2026-11-01&to=2027-12-31");
  assert.ok(rep.body.total >= 4);
  assert.ok(rep.body.byStaff.some((s: any) => s.staff === "Sales One"));

  // Rules and activity log: full admins only.
  role = "STAFF"; me = "s-1";
  assert.equal((await call("/leads/rules", "PUT", { hotSearches: 3 })).status, 403);
  assert.equal((await call("/activity")).status, 403);
  role = "SUPER_ADMIN"; me = "admin-1";
  const saved = await call("/leads/rules", "PUT", { hotSearches: 3, followUpHours: 12 });
  assert.equal(saved.body.rules.hotSearches, 3);
  const log = await call("/activity");
  assert.ok(log.body.rows.some((r: any) => r.action === "LEAD_UPDATED" && r.by === "Owner"));

  // Staff section.
  assert.equal(sectionFor("/api/admin/customers/ZB10001"), "customers");
  assert.equal(sectionFor("/api/admin/leads/abc/activities"), "customers");
  assert.equal(sectionFor("/api/admin/activity"), null);
  assert.equal(staffCanOpen("/api/admin/leads", ["customers"]), true);
  assert.equal(staffCanOpen("/api/admin/leads", ["bookings"]), false);
});

test("customer filters: booked, never booked, several searches, same fare, destination", async () => {
  role = "SUPER_ADMIN"; me = "admin-1";
  const names = async (qs: string) => (await call(`/customers?${qs}`)).body.customers.map((c: any) => c.name).sort();
  assert.deepEqual(await names("segment=booked"), ["Ayesha", "Faisal"]);
  const never = await names("segment=not_booked");
  assert.ok(never.includes("Rahul") && never.includes("Sana") && !never.includes("Faisal") && !never.includes("Ayesha"));
  assert.deepEqual(await names("segment=unbooked_many"), ["Rahul"]);          // two COK-JED searches, no paid booking
  assert.ok(!(await names("segment=same_fare")).includes("Ayesha"));          // searched 5 times but booked
  assert.ok((await names("destination=JED")).includes("Rahul"));
  assert.ok(!(await names("destination=JED")).includes("Ayesha"));
  assert.ok((await names("origin=ccj&destination=dxb")).includes("Faisal"));
});

test("bookings list: search by ZB number, booking ID, route, travel date, payment", async () => {
  const { bookingsAdminRoutes } = await import("../src/routes/admin/bookings.js");
  const b = () => new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "TENANT_ADMIN"); await next(); })
    .route("/bookings", bookingsAdminRoutes);
  const get = async (qs: string) => (await (await b().request(`/bookings?${qs}`, {}, env)).json()) as any;
  const ids = async (qs: string) => (await get(qs)).bookings.map((x: any) => x.id).sort();
  const all = await get("");
  assert.equal(all.total, 3);
  const hot = all.bookings.find((x: any) => x.id === "bk-hot");
  assert.equal(hot.customerId, "ZB10002");
  assert.equal(hot.airline, "Air India Express");
  assert.equal(hot.flightNumber, "IX 345");
  assert.equal(hot.paymentStatus, "SUCCESS");
  assert.equal(hot.paid, true);
  assert.deepEqual(await ids("q=ZB10005"), ["bk-paid"]);
  assert.deepEqual(await ids("q=bk-unp"), ["bk-unpaid"]);
  assert.deepEqual(await ids("payment=unpaid"), ["bk-unpaid"]);
  assert.equal((await ids("origin=CCJ&destination=DXB&from=2026-12-20&to=2026-12-20")).length, 3);
  assert.deepEqual(await ids("destination=JED"), []);
  assert.deepEqual(await ids("to=2026-12-19"), []);
  assert.equal((await get("limit=2")).bookings.length, 2);
  assert.equal((await get("limit=2")).total, 3);
});

test("fare drop details: current fare, customer, WhatsApp status", async () => {
  const { fareDropDetails } = await import("../src/routes/admin/analytics.js");
  await pg.query(`INSERT INTO fare_history (tenant_id, origin, destination, travel_date, currency, day, min_price, last_price, samples) VALUES
    ($1, 'CCJ', 'DXB', '2026-12-20', 'INR', '2026-12-01', 20000, 20000, 1), ($1, 'CCJ', 'DXB', '2026-12-20', 'INR', '2026-12-03', 18500, 18500, 2)`, [T]);
  await pg.query(`INSERT INTO whatsapp_logs (tenant_id, to_phone, category, status, created_at) VALUES ($1, '+919800000003', 'alert', 'DELIVERED', '2026-12-03T10:00:00Z')`, [T]);
  const d = await fareDropDetails(db, T, [{ origin: "CCJ", destination: "DXB", date: "2026-12-20", currency: "INR", phone: "+919800000003", email: null }]);
  assert.deepEqual(d.current.get("CCJ-DXB-2026-12-20-INR"), { price: 18500, day: "2026-12-03" });
  assert.equal(d.byPhone.get("+919800000003")?.customerId, "ZB10003");
  assert.equal(d.whatsapp.get("+919800000003")?.status, "DELIVERED");
});
