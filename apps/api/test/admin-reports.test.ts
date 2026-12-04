import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { analyticsAdminRoutes } from "../src/routes/admin/analytics.js";
import { applyReferral, myReferral, recordReferralClick, rewardReferral } from "../src/lib/referral.js";

const T = "rep-tenant";
let db: any, pg: TestSql;
function memoryKv() {
  const store = new Map<string, string>();
  return {
    async get(k: string, t?: string) { const v = store.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    async put(k: string, v: string) { store.set(k, v); },
    async delete(k: string) { store.delete(k); },
    async list({ prefix = "" }: { prefix?: string } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
  };
}
const env: any = { FARE_CACHE_KV: memoryKv(), SESSIONS_KV: memoryKv(), TENANT_CACHE_KV: memoryKv(), JWT_SECRET: "s3cret" };
const app = (role = "SUPER_ADMIN") => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", role); await next(); })
  .route("/a", analyticsAdminRoutes);
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const get = async (path: string, role?: string) => (await app(role).request(`/a${path}${path.includes("?") ? "&" : "?"}from=${today}&to=${today}`, {}, env));

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Rep', 'rep')`, [T]);
  await pg.query(`INSERT INTO users (id, tenant_id, email, name, role) VALUES ('u-ref', $1, 'ref@example.com', 'Ravi', 'CUSTOMER'), ('u-friend', $1, 'friend@example.com', 'Fathima', 'CUSTOMER')`, [T]);
  await pg.query(`INSERT INTO whatsapp_logs (id, tenant_id, to_phone, category, status, via) VALUES ('w1', $1, '+919847012345', 'alert', 'READ', 'cloud'), ('w2', $1, '+919800000000', 'alert', 'FAILED', 'cloud'), ('w3', $1, '+919800000001', 'ticket', 'DELIVERED', 'cloud')`, [T]);
  await env.FARE_CACHE_KV.put(`falert:${T}:a1`, JSON.stringify({ id: "a1", tenantId: T, origin: "CCJ", destination: "DXB", date: "2026-12-20", currency: "INR", targetPrice: 19000, seenPrice: 20000, email: null, phone: "+919847012345", createdAt: Date.now(), lastPrice: 18500, notifications: 1 }));
  await env.FARE_CACHE_KV.put(`falert_route:${T}:CCJ-DXB:2026-12-20:INR`, JSON.stringify(["a1"]));
});

test("fare alert subscribers: per route, contacts masked for staff without Bookings", async () => {
  const d = await (await get("/fare-alerts")).json() as any;
  assert.deepEqual(d.summary, { active: 1, created: 1, whatsapp: 1, email: 0, push: 0, notified: 1, droppedNow: 0 });
  assert.equal(d.routes[0].alerts, 1);
  assert.equal(d.rows[0].phone, "+919847012345");
  const staff = await (await get("/fare-alerts", "STAFF")).json() as any;
  assert.equal(staff.rows[0].phone, "•••2345");
  const csv = await (await get("/fare-alerts?format=csv")).text();
  assert.match(csv, /CCJ,DXB,2026-12-20/);
});

test("notification delivery report: summary by type and status, filters", async () => {
  const d = await (await get("/notifications?channel=whatsapp")).json() as any;
  assert.equal(d.rows.length, 3);
  const failed = await (await get("/notifications?channel=whatsapp&status=FAILED")).json() as any;
  assert.equal(failed.rows.length, 1);
  assert.equal(failed.rows[0].category, "alert");
  const s = Object.fromEntries(d.summary.map((r: any) => [`${r.category}:${r.status}`, Number(r.n)]));
  assert.deepEqual(s, { "alert:FAILED": 1, "alert:READ": 1, "ticket:DELIVERED": 1 });
});

test("referral performance: clicks, joined, booked", async () => {
  const mine = await myReferral(env, T, "u-ref");
  assert.match(mine.link, /\?ref=FP[A-Z0-9]{6}$/);
  await recordReferralClick(env, T, mine.code);
  await recordReferralClick(env, T, mine.code.toLowerCase());
  assert.equal(await recordReferralClick(env, T, "NOPE1234"), false);
  await pg.query(`UPDATE users SET created_at = $1 WHERE id = 'u-friend'`, [new Date().toISOString()]);
  await applyReferral(env, db, T, "u-friend", mine.code);
  const d = await (await get("/referrals")).json() as any;
  assert.equal(d.summary.clicks, 2);
  assert.equal(d.summary.joined, 1);
  assert.equal(d.summary.booked, 0);
  assert.equal(d.referrals[0].friend, "Fathima · friend@example.com");
  assert.equal(d.referrers[0].code, mine.code);
  await rewardReferral(env, db, { id: "bk-x", tenantId: T, userId: "u-friend" }).catch(() => {});
  const d2 = await (await get("/referrals")).json() as any;
  assert.equal(d2.summary.booked, 1);
  assert.equal(d2.referrals[0].bookingId, "bk-x");
});
