// Payment price lock vs. baggage reprice (lib/booking-price-lock.ts) on SQLite (D1 stand-in) with
// the repository's D1 migrations. Each operation is one conditional UPDATE, so of two competing
// writers on the same booking only one may win.
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { freezeBookingPrice as freeze, applyBookingBaggage as apply, releaseRejectedWalletPrice as release } from "../src/lib/booking-price-lock.js";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";

const T = "tenant-price-lock";
let db: any;
let pg: TestSql;
let count = 0;

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Price lock', 'price-lock')`, [T]);
});
beforeEach(async () => { await pg.exec(`DELETE FROM payments; DELETE FROM bookings;`); });

async function fresh() {
  const id = `b${++count}`;
  await pg.query(`INSERT INTO bookings (id, tenant_id, channel, status, trip_type, origin, destination, departure_date, flight_data, base_fare, taxes, total_amount, currency, supplier)
    VALUES ($1, $2, 'B2C_WEB', 'PAYMENT_PENDING', 'ONEWAY', 'COK', 'DXB', '2027-01-01T00:00:00.000Z', $3, 100, 0, 100, 'INR', 'AKBAR')`,
    [id, T, JSON.stringify({ checkoutPriceProtocol: 1 })]);
  return { id, totalAmount: "100", currency: "INR", flightData: { checkoutPriceProtocol: 1 } as unknown };
}
const next = (tag: string) => ({ total: "150", baseFare: "150", flightData: { checkoutPriceProtocol: 1, baggageVersion: tag }, expiresAt: new Date(Date.now() + 60_000).toISOString() });
const row = async (id: string) => (await pg.query<any>(`SELECT * FROM bookings WHERE id = $1`, [id])).rows[0];
const wins = (r: PromiseSettledResult<unknown>[]) => r.filter((x) => x.status === "fulfilled").length;

test("payment freeze vs baggage reprice: exactly one wins (20 races)", async () => {
  for (let i = 0; i < 20; i++) {
    const b = await fresh();
    assert.equal(wins(await Promise.allSettled([freeze(db, T, b), apply(db, T, b, next("a"))])), 1);
  }
});

test("apply/apply and freeze/freeze races: exactly one wins; stale revisions are refused", async () => {
  let b = await fresh();
  assert.equal(wins(await Promise.allSettled([apply(db, T, b, next("a")), apply(db, T, b, next("b"))])), 1);
  await assert.rejects(freeze(db, T, b));                                   // stale total / flight data
  const r = await row(b.id);
  await freeze(db, T, { ...b, totalAmount: String(r.total_amount), flightData: r.flight_data });
  await assert.rejects(apply(db, T, { ...b, totalAmount: String(r.total_amount), flightData: r.flight_data }, next("stale")));   // frozen

  b = await fresh();
  assert.equal(wins(await Promise.allSettled([freeze(db, T, b), freeze(db, T, b)])), 1);
});

test("ledger, tenant and expiry guards", async () => {
  let b = await fresh();
  await pg.query(`INSERT INTO payments (booking_id, gateway, amount, currency) VALUES ($1, 'PHONEPE', 100, 'INR')`, [b.id]);
  await assert.rejects(apply(db, T, b, next("paid")));
  b = await fresh();
  await assert.rejects(apply(db, "other", b, next("tenant")));
  await assert.rejects(apply(db, T, b, { ...next("expired"), expiresAt: "2000-01-01T00:00:00Z" }));
});

test("release: only the owner of the freeze can undo it", async () => {
  const b = await fresh();
  const owner = await freeze(db, T, b);
  await release(db, T, b.id, "foreign-owner");
  await assert.rejects(apply(db, T, b, next("foreign")));
  await release(db, T, b.id, owner);
  const unlocked = await row(b.id);
  assert.equal(unlocked.flight_data.paymentPriceFrozen, false);
  assert.equal(unlocked.flight_data.paymentFreezeId, undefined);
  await apply(db, T, { ...b, flightData: unlocked.flight_data }, next("released"));
  assert.equal(Number((await row(b.id)).total_amount), 150);
});
