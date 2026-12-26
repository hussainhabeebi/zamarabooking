import test from "node:test";
import assert from "node:assert/strict";
import { convenienceFeeFor, DEFAULT_CONVENIENCE_FEE, gatewayRatePct, resolveConvenienceFee } from "../src/lib/convenience-fee.js";
import { convenienceFee as webFee } from "../../web/app/lib/convenience-fee.js";

const fee = DEFAULT_CONVENIENCE_FEE;

test("fee covers the gateway's whole deduction (rate + 18% GST, charged on the fee too)", () => {
  // ₹10,000 fare, PhonePe 1.99% → charge ₹10,241. PhonePe takes 1.99% of 10,241 = 203.80 + 18% GST = 240.49.
  const standard = convenienceFeeFor(10000, gatewayRatePct(fee, "PHONEPE", "STANDARD"), fee);
  assert.equal(standard, 241);
  const charged = 10000 + standard;
  const deduction = charged * 0.0199 * 1.18;
  assert.ok(charged - deduction >= 10000, `company receives ${charged - deduction}`);

  // Amex / Diners / corporate: 2.94% → ₹360.
  const premium = convenienceFeeFor(10000, gatewayRatePct(fee, "PHONEPE", "PREMIUM"), fee);
  assert.equal(premium, 360);
  assert.ok(10000 + premium - (10000 + premium) * 0.0294 * 1.18 >= 10000);
});

test("covers the deduction across many fares", () => {
  for (const rate of [1.99, 2.94]) {
    for (let fare = 1; fare < 400000; fare = Math.round(fare * 1.37 + 7)) {
      const f = convenienceFeeFor(fare, rate, fee);
      const charged = fare + f;
      assert.ok(charged - charged * (rate / 100) * 1.18 >= fare - 1e-9, `${rate}% on ${fare}`);
      assert.ok(f <= Math.ceil(fare * 0.04), `fee stays small: ${f} on ${fare}`);
    }
  }
});

test("options: plain rate, no GST, switched off, invalid saved values", () => {
  assert.equal(convenienceFeeFor(10000, 1.99, { ...fee, grossUp: false }), 235);   // 199 + 35.82
  assert.equal(convenienceFeeFor(10000, 1.99, { ...fee, coverGst: false }), 204);  // 10000/0.9801 − 10000 = 203.04
  assert.equal(convenienceFeeFor(10000, 0, fee), 0);
  assert.equal(convenienceFeeFor(0, 1.99, fee), 0);
  assert.equal(convenienceFeeFor(10000, 60, fee), 0);                               // nonsense rate: no fee
  const r = resolveConvenienceFee({ convenienceFee: { enabled: false, phonepe: { standardPct: -1, premiumPct: 99 } } as never });
  assert.equal(r.enabled, false);
  assert.deepEqual(r.phonepe, { standardPct: 1.99, premiumPct: 2.94 });
  assert.equal(resolveConvenienceFee(null).nomod.pct, 0);
  assert.equal(gatewayRatePct(fee, "RAZORPAY", "PREMIUM"), 0);
});

test("the website shows exactly what the API charges", () => {
  const cfg = { enabled: true, gstPct: 18, coverGst: true, grossUp: true, rates: { PHONEPE: { STANDARD: 1.99, PREMIUM: 2.94 }, NOMOD: { STANDARD: 1.5, PREMIUM: 1.5 } } };
  for (const fare of [1, 99.5, 4321, 10000, 87654.32]) {
    assert.equal(webFee(cfg, fare, "PHONEPE", "STANDARD"), convenienceFeeFor(fare, 1.99, fee));
    assert.equal(webFee(cfg, fare, "PHONEPE", "PREMIUM"), convenienceFeeFor(fare, 2.94, fee));
    assert.equal(webFee(cfg, fare, "NOMOD", "STANDARD"), convenienceFeeFor(fare, 1.5, fee));
  }
  assert.equal(webFee({ ...cfg, enabled: false }, 10000, "PHONEPE", "STANDARD"), 0);
  assert.equal(webFee(null, 10000, "PHONEPE", "STANDARD"), 0);
});

// PhonePe checkout route: customers are charged fare + fee and the fee is recorded on the
// booking; agency bookings are charged the fare only.
async function phonePeCheckout(t: { after(fn: () => void): void }, booking: Record<string, unknown>, feeTier?: "STANDARD" | "PREMIUM") {
  const { Hono } = await import("hono");
  const { paymentRoutes } = await import("../src/routes/payments.js");
  const { bookings } = await import("@zamrabooking/db/schema");
  const old = global.fetch;
  t.after(() => { global.fetch = old; });
  const ledger: any[] = [], updates: any[] = [];
  let paise: number | null = null;
  const db: any = {
    all: async () => [{ id: booking.id }],                       // price freeze succeeds
    run: async () => ({}),
    select: () => ({ from: (table: any) => ({ where: () => {
      const rows = table === bookings ? [booking] : ledger;
      return { limit: async () => rows, then: (resolve: any) => Promise.resolve(rows).then(resolve) };
    } }) }),
    insert: () => ({ values: async (p: any) => { ledger.push(p); } }),
    update: () => ({ set: (v: any) => ({ where: async () => { updates.push(v); } }) }),
  };
  const app = new Hono();
  app.use("*", async (c: any, next) => { c.set("db", db); c.set("tenantId", "t"); c.set("userRole", "CHECKOUT"); c.set("checkoutBookingId", booking.id); await next(); });
  app.route("/payments", paymentRoutes);
  global.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes("/oauth/token")) return Response.json({ access_token: "fixture-token", expires_at: Math.floor(Date.now() / 1000) + 3600 });
    if (String(url).includes("/checkout/v2/pay")) {
      paise = JSON.parse(String(init?.body)).amount;
      return Response.json({ orderId: "OMO-fixture", redirectUrl: "https://mercury.phonepe.com/fixture", expireAt: Date.now() + 1_200_000 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  const kv = { get: async () => JSON.stringify({ phonepe: { enabled: true, clientId: "fixture", clientSecret: "fixture" } }), put: async () => {} };
  const env: any = { TENANT_CACHE_KV: kv };
  const res = await app.request("/payments/checkout", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bookingId: booking.id, gateway: "PHONEPE", ...(feeTier ? { feeTier } : {}) }),
  }, env);
  return { res, body: await res.json() as any, paise, ledger, updates };
}

const customerBooking = () => ({ id: "b1", status: "PAYMENT_PENDING", totalAmount: "10000.00", currency: "INR", heldUntil: null, flightData: { checkoutPriceProtocol: 1 }, channel: "B2C_WEB", agentId: null, contactEmail: "fixture@example.invalid", contactPhone: "0000000000" });

test("customer PhonePe payment: fare + convenience fee charged and recorded", async (t) => {
  const r = await phonePeCheckout(t, customerBooking());
  assert.equal(r.res.status, 200);
  assert.equal(r.paise, 1024100);
  assert.equal(r.body.amount, 10241);
  assert.equal(r.body.convenienceFee, 241);
  assert.equal(r.updates[0].convenienceFee, "241.00");
  assert.equal(r.ledger[0].amount, "10241");
  assert.equal(r.ledger[0].gatewayResponse.convenienceFee.amount, 241);
});

test("Amex / Diners / corporate card pays the higher fee", async (t) => {
  const r = await phonePeCheckout(t, customerBooking(), "PREMIUM");
  assert.equal(r.paise, 1036000);
  assert.equal(r.ledger[0].paymentMethod, "premium_card");
});

test("agency bookings never pay the convenience fee", async (t) => {
  const r = await phonePeCheckout(t, { ...customerBooking(), channel: "B2B_PORTAL", agentId: "a1" });
  assert.equal(r.res.status, 200);
  assert.equal(r.paise, 1000000);
  assert.equal(r.body.convenienceFee, 0);
  assert.equal(r.updates.length, 0);
});
