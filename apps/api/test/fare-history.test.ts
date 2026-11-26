import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { analyticsAdminRoutes } from "../src/routes/admin/analytics.js";
import { purgeFareHistory, readFareHistory, recordFareHistory } from "../src/lib/fare-history.js";

const T = "fh-tenant";
let db: any, pg: TestSql;
const shape = (over: Record<string, unknown> = {}) => ({
  origin: "CCJ", destination: "DXB", departureDate: "2026-12-20", tripType: "ONEWAY", cabinClass: "ECONOMY",
  adults: 1, currency: "INR", fareType: "REGULAR", ...over,
}) as any;
const fares = (...prices: number[]) => prices.map((p) => ({ totalFare: p, currency: "INR" }));
// India days: 19 Nov 10:00 IST = 04:30 UTC, and so on.
const at = (day: string, hhmm = "04:30") => new Date(`${day}T${hhmm}:00Z`);
const q = { origin: "CCJ", destination: "DXB", travelDate: "2026-12-20", currency: "INR" };

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'FH', 'fh')`, [T]);
});

test("records the lowest fare per India day: min kept, latest updated, searches counted", async () => {
  assert.equal(await recordFareHistory(db, T, shape(), fares(20500, 20000), at("2026-11-19")), 20000);
  await recordFareHistory(db, T, shape(), fares(21000), at("2026-11-19", "10:00"));   // later the same day, higher
  await recordFareHistory(db, T, shape(), fares(19500), at("2026-11-20"));
  await recordFareHistory(db, T, shape(), fares(19000), at("2026-11-21"));
  await recordFareHistory(db, T, shape(), fares(18500), at("2026-11-22"));
  const h = await readFareHistory(db, T, q);
  assert.deepEqual(h.days.map((d) => [d.day, d.price, d.change]), [
    ["2026-11-19", 20000, null], ["2026-11-20", 19500, -500], ["2026-11-21", 19000, -500], ["2026-11-22", 18500, -500],
  ]);
  assert.equal(h.days[0].last, 21000);
  assert.equal(h.days[0].samples, 2);
  assert.equal(h.lowest, 18500);
  assert.equal(h.highest, 20000);
  assert.equal(h.first?.price, 20000);
  assert.equal(h.latest?.price, 18500);
});

test("an India day starts at 18:30 UTC", async () => {
  // 23:00 UTC on 22 Nov is 04:30 IST on 23 Nov.
  await recordFareHistory(db, T, shape({ destination: "JED" }), fares(25000), new Date("2026-11-22T23:00:00Z"));
  const h = await readFareHistory(db, T, { ...q, destination: "JED" });
  assert.deepEqual(h.days.map((d) => d.day), ["2026-11-23"]);
});

test("skips what the price calendar skips: round trips, business, special fares, no fares", async () => {
  assert.equal(await recordFareHistory(db, T, shape({ destination: "DMM", tripType: "ROUNDTRIP" }), fares(1000)), null);
  assert.equal(await recordFareHistory(db, T, shape({ destination: "DMM", cabinClass: "BUSINESS" }), fares(1000)), null);
  assert.equal(await recordFareHistory(db, T, shape({ destination: "DMM", fareType: "STUDENT" }), fares(1000)), null);
  assert.equal(await recordFareHistory(db, T, shape({ destination: "DMM" }), []), null);
  assert.equal((await readFareHistory(db, T, { ...q, destination: "DMM" })).days.length, 0);
});

test("per adult, with markup: uses displayPrice and the adult share", async () => {
  // 2 adults, total 40,000 shown as 42,000 with markup → 21,000 per adult.
  await recordFareHistory(db, T, shape({ destination: "AUH", adults: 2 }), [{ totalFare: 40000, displayPrice: 42000 }], at("2026-11-19"));
  assert.equal((await readFareHistory(db, T, { ...q, destination: "AUH" })).days[0].price, 21000);
});

test("purge removes only rows more than 30 days past the travel date", async () => {
  await recordFareHistory(db, T, shape({ destination: "BAH", departureDate: "2026-09-01" }), fares(9000), at("2026-08-20"));
  await recordFareHistory(db, T, shape({ destination: "BAH", departureDate: "2026-11-10" }), fares(9100), at("2026-11-01"));
  const r = await purgeFareHistory(db, new Date("2026-11-26T06:00:00Z"));
  assert.equal(r.fareHistory, 1);
  assert.equal((await readFareHistory(db, T, { ...q, destination: "BAH", travelDate: "2026-09-01" })).days.length, 0);
  assert.equal((await readFareHistory(db, T, { ...q, destination: "BAH", travelDate: "2026-11-10" })).days.length, 1);
  assert.equal((await readFareHistory(db, T, q)).days.length, 4); // other routes untouched
});

test("tenants never see each other's history", async () => {
  await recordFareHistory(db, "other", shape(), fares(100), at("2026-11-22"));
  assert.equal((await readFareHistory(db, T, q)).lowest, 18500);
});

test("Admin: day-by-day history, route list, CSV and input checks", async () => {
  const env: any = { JWT_SECRET: "s" };
  const app = new Hono<any>()
    .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "SUPER_ADMIN"); await next(); })
    .route("/a", analyticsAdminRoutes);
  const range = "from=2026-11-01&to=2026-11-26";
  const d = await (await app.request(`/a/fare-history?origin=ccj&destination=dxb&date=2026-12-20&${range}`, {}, env)).json() as any;
  assert.equal(d.days.length, 4);
  assert.equal(d.days[3].change, -500);
  const routes = await (await app.request(`/a/fare-history/routes?${range}`, {}, env)).json() as any;
  assert.ok(routes.rows.some((r: any) => r.origin === "CCJ" && r.destination === "DXB" && r.travelDate === "2026-12-20" && Number(r.days) === 4));
  const csv = await app.request(`/a/fare-history?origin=CCJ&destination=DXB&date=2026-12-20&format=csv&${range}`, {}, env);
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /Date seen/);
  assert.match(text, /2026-11-22/);
  assert.equal((await app.request(`/a/fare-history?origin=CCJ&date=2026-12-20&${range}`, {}, env)).status, 400);
});
