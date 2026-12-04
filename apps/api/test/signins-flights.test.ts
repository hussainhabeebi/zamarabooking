// Sign-in history and the flight shown on each search (migration 0008, docs/crm.md).
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { cheapestFlight, purgeAnalytics, recordSearchFlight } from "../src/lib/search-analytics.js";
import { recordSignIn, signInLabel } from "../src/lib/sign-ins.js";
import { customersAdminRoutes } from "../src/routes/admin/customers.js";

const T = "sf-tenant";
let db: any, pg: TestSql;
const kv = () => { const m = new Map<string, string>(); return { async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); }, async list() { return { keys: [], list_complete: true }; } }; };
const env: any = { TENANT_CACHE_KV: kv(), SESSIONS_KV: kv(), FARE_CACHE_KV: kv(), JWT_SECRET: "s" };
const app = () => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "SUPER_ADMIN"); c.set("userId", "admin"); await next(); })
  .route("/customers", customersAdminRoutes);
const headers = (h: Record<string, string>) => ({ header: (n: string) => h[n.toLowerCase()] });

const fare = (o: Record<string, unknown>) => ({ totalFare: 10000, currency: "INR", airline: "6E", airlineName: "IndiGo", flightNumber: "6E 1401",
  departureTime: "2026-12-20T04:35:00", stops: 0, ...o });

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'SF', 'sf')`, [T]);
  await pg.query(`INSERT INTO users (id, tenant_id, name, phone, role) VALUES ('c-1', $1, 'Ayesha', '+919800000002', 'CUSTOMER')`, [T]);
});

test("cheapest flight: same price rule as the lowest fare, safe fields only", () => {
  const data = { fares: [
    fare({ totalFare: 22000 }),
    fare({ totalFare: 18000, airline: "IX", airlineName: "Air India Express", flightNumber: "IX 345", stops: 1 }),
    fare({ totalFare: 0, airline: "XX" }),                              // no price: ignored
  ] };
  assert.deepEqual(cheapestFlight(data, 2), {
    airlineCode: "IX", airlineName: "Air India Express", flightNumber: "IX 345", departureTime: "2026-12-20T04:35:00", stops: 1, fare: 9000, currency: "INR",
  });
  // The website price (displayPrice) decides, as for lowestFare.
  const shown = cheapestFlight({ fares: [fare({ totalFare: 18000, displayPrice: 25000, airline: "IX" }), fare({ totalFare: 20000, airline: "6E" })] }, 1);
  assert.equal(shown?.airlineCode, "6E");
  assert.equal(cheapestFlight({ fares: [fare({ stopsUnknown: true, stops: 0 })] }, 1)?.stops, null);
  assert.equal(cheapestFlight({ fares: [{ totalFare: 100 }] }, 1), null);   // nothing to show
  assert.equal(cheapestFlight({ fares: [] }, 1), null);
  assert.equal(cheapestFlight(null, 1), null);
});

test("search flight is saved per search record and replaced by the latest answer", async () => {
  await pg.query(`INSERT INTO search_events (id, tenant_id, dedupe_key, user_id, trip_type, origin, destination, departure_date, adults, cabin_class, currency, outcome)
    VALUES ('se-1', $1, 'k1', 'c-1', 'ONEWAY', 'CCJ', 'DXB', '2026-12-20', 1, 'ECONOMY', 'INR', 'RESULTS')`, [T]);
  await recordSearchFlight(db, T, "se-1", cheapestFlight({ fares: [fare({})] }, 1));
  await recordSearchFlight(db, T, "se-1", cheapestFlight({ fares: [fare({ airline: "IX", airlineName: "Air India Express", flightNumber: "IX 345", stops: 1 })] }, 1));
  await recordSearchFlight(db, T, "se-1", null);   // no flight in the answer: nothing changes
  const rows = (await pg.query(`SELECT * FROM search_event_flights`)).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].flight_number, "IX 345");
  assert.equal(Number(rows[0].fare), 10000);
});

test("sign-ins: method, device type and country only; a failure never throws", async () => {
  await recordSignIn(db, T, "c-1", "otp", headers({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile", "cf-ipcountry": "AE" }));
  await recordSignIn(db, T, "c-1", "social:google", headers({}));
  await recordSignIn({ insert: () => { throw new Error("no table"); } }, T, "c-1", "otp");   // swallowed
  const rows = (await pg.query(`SELECT method, device, country FROM customer_sign_ins WHERE user_id = 'c-1' ORDER BY created_at, method`)).rows;
  assert.deepEqual(rows.map((r: any) => [r.method, r.device, r.country]).sort(), [["otp", "mobile", "AE"], ["social:google", null, null]]);
  assert.equal(signInLabel("otp"), "Mobile code (OTP)");
  assert.equal(signInLabel("social:google"), "Google account");
});

test("customer profile shows sign-ins and the airline / flight on each search", async () => {
  const r = await app().request("/customers/c-1", {}, env);
  assert.equal(r.status, 200);
  const p = await r.json() as any;
  assert.equal(p.signIns.length, 2);
  assert.ok(p.signIns.some((s: any) => s.label === "Mobile code (OTP)" && s.device === "mobile" && s.country === "AE"));
  assert.deepEqual(p.searches[0].flight, { airline: "Air India Express", airlineCode: "IX", flightNumber: "IX 345", departureTime: "2026-12-20T04:35:00", stops: 1 });
});

test("retention: a search's flight is removed with its search record", async () => {
  await pg.query(`UPDATE search_events SET first_seen_at = '2020-01-01T00:00:00.000Z' WHERE id = 'se-1'`);
  await pg.query(`UPDATE search_event_flights SET updated_at = '2020-01-01T00:00:00.000Z'`);
  await purgeAnalytics(db, new Date("2026-12-04T00:00:00Z"));
  assert.equal((await pg.query(`SELECT * FROM search_event_flights`)).rows.length, 0);
});
