import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { authRoutes } from "../src/routes/auth.js";
import { analyticsAdminRoutes } from "../src/routes/admin/analytics.js";
import { ENTRY_PER_IP_HOUR } from "../src/lib/site-entries.js";

const T = "entry-tenant";
let db: any, pg: TestSql;
function memoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    async get(k: string, t?: string) { const v = store.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    async put(k: string, v: string) { store.set(k, v); },
    async delete(k: string) { store.delete(k); },
  };
}
const env: any = { SESSIONS_KV: memoryKv(), JWT_SECRET: "s", ENVIRONMENT: "test" };
const app = (role = "SUPER_ADMIN") => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", role); await next(); })
  .route("/auth", authRoutes).route("/a", analyticsAdminRoutes);
const enter = (body: unknown, ip = "2.2.2.2") => app().request("/auth/customer/enter", {
  method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body),
}, env);
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Entry', 'entry')`, [T]);
});

test("name + mobile number saves the visitor; no token, no account", async () => {
  const r = await enter({ name: "  Ravi   K ", phone: "98466 06766" });
  assert.equal(r.status, 200);
  const d = await r.json() as any;
  assert.deepEqual(d, { ok: true, phone: "+919846606766", name: "Ravi K", returning: false });
  assert.equal(d.token, undefined);
  assert.equal((await pg.query(`SELECT count(*) AS n FROM users WHERE tenant_id = $1`, [T])).rows[0].n, 0);
  const [row] = (await pg.query(`SELECT name, phone, entries FROM site_entries WHERE tenant_id = $1`, [T])).rows;
  assert.deepEqual(row, { name: "Ravi K", phone: "+919846606766", entries: 1 });
});

test("the same number again: one row, count goes up, latest name kept", async () => {
  const d = await (await enter({ name: "Ravi Kumar", phone: "+91 98466 06766" })).json() as any;
  assert.equal(d.returning, true);
  const rows = (await pg.query(`SELECT name, entries FROM site_entries WHERE tenant_id = $1`, [T])).rows;
  assert.deepEqual(rows, [{ name: "Ravi Kumar", entries: 2 }]);
});

test("checks the name and the number", async () => {
  assert.equal((await enter({ name: "R", phone: "9846606766" })).status, 400);
  assert.equal((await enter({ name: "Ravi", phone: "12345" })).status, 400);
  assert.equal((await enter({ name: "<b>Ravi</b>", phone: "+971501234567" })).status, 200);
  const [g] = (await pg.query(`SELECT name FROM site_entries WHERE phone = '+971501234567'`)).rows;
  assert.equal(g.name, "bRavi/b");
});

test(`limit: ${ENTRY_PER_IP_HOUR} per IP per hour`, async () => {
  for (let i = 0; i < ENTRY_PER_IP_HOUR; i++) assert.equal((await enter({ name: "Spam Bot", phone: `98000${String(i).padStart(5, "0")}` }, "9.9.9.9")).status, 200);
  const r = await enter({ name: "Spam Bot", phone: "9811111111" }, "9.9.9.9");
  assert.equal(r.status, 429);
});

test("Admin report: totals, names / numbers only for admins who may see customers, CSV", async () => {
  const d = await (await app().request(`/a/sign-ins?from=${today}&to=${today}`, {}, env)).json() as any;
  assert.equal(d.customers, true);
  assert.equal(d.totals.people, 2 + ENTRY_PER_IP_HOUR);
  assert.equal(d.totals.entries, 3 + ENTRY_PER_IP_HOUR);
  assert.ok(d.rows.some((r: any) => r.phone === "+919846606766" && r.name === "Ravi Kumar" && r.entries === 2));
  const staff = await (await app("STAFF").request(`/a/sign-ins?from=${today}&to=${today}`, {}, env)).json() as any;
  assert.equal(staff.customers, false);
  assert.ok(staff.rows.every((r: any) => r.phone.startsWith("•••") && r.name.endsWith("•••")));
  const csv = await app().request(`/a/sign-ins?from=${today}&to=${today}&format=csv`, {}, env);
  assert.equal(csv.status, 200);
  assert.match(await csv.text(), /Times signed in[\s\S]*Ravi Kumar/);
});
