// ZAMRA B2F wallet: UPI top-ups verified by staff, fare quotes paid from the balance on approval,
// refunds and adjustments. SQLite (node:sqlite behind a D1 stand-in) built from the repository's migrations.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { b2fRoutes } from "../src/routes/b2f.js";
import { b2fAdminRoutes } from "../src/routes/admin/b2f.js";
import { signB2fToken } from "../src/lib/b2f.js";
import { applyWalletTxn, walletBalance } from "../src/lib/b2f-wallet.js";

const T = "b2f-tenant";
let db: any, pg: TestSql;
const kv = () => { const m = new Map<string, string>(); return { async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } }; };
const r2 = new Map<string, unknown>();
const env: any = {
  TENANT_CACHE_KV: kv(), SESSIONS_KV: kv(), JWT_SECRET: "test-secret",
  DOCUMENTS_R2: { async put(k: string, v: unknown) { r2.set(k, v); }, async get(k: string) { return r2.has(k) ? { body: "x" } : null; }, async delete(k: string) { r2.delete(k); } },
};
const ctx = { waitUntil(p: Promise<unknown>) { p?.catch?.(() => {}); }, passThroughOnException() {} } as any;

const freelancerApp = () => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); await next(); })
  .route("/api/b2f", b2fRoutes);
const adminApp = () => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "SUPER_ADMIN"); c.set("userId", "staff-1"); await next(); })
  .route("/admin", b2fAdminRoutes);

async function parse(r: Response) { const t = await r.text(); try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t as any }; } }
async function asFreelancer(fid: string, path: string, init: RequestInit = {}) {
  const token = await signB2fToken(env, T, fid);
  return parse(await freelancerApp().request(`/api/b2f${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } }, env, ctx));
}
const fJson = (fid: string, path: string, body: unknown) => asFreelancer(fid, path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
async function admin(path: string, method = "GET", body?: unknown) {
  return parse(await adminApp().request(`/admin${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, env, ctx));
}
function topupForm(amount: string, utr: string) {
  const fd = new FormData();
  fd.set("amount", amount); fd.set("transactionId", utr);
  fd.set("screenshot", new File([new Uint8Array([1, 2, 3])], "pay.png", { type: "image/png" }));
  return fd;
}
const rows = (q: string, p: unknown[] = []) => pg.query(q, p).then((r: any) => r.rows ?? r);

let reqNo = 1000;
async function quoted(fid: string, fare: number, status = "QUOTED") {
  const id = `br-${++reqNo}`;
  await pg.query(`INSERT INTO b2f_booking_requests (id, tenant_id, request_no, freelancer_id, customer_name, origin, destination, depart_date, status, quoted_fare, currency)
    VALUES ($1, $2, $3, $4, 'Rahul', 'COK', 'DXB', '2027-01-20', $5, $6, 'INR')`, [id, T, reqNo, fid, status, fare]);
  return id;
}

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'B2F', 'b2f-test')`, [T]);
  await pg.query(`INSERT INTO users (id, tenant_id, name, phone, role) VALUES ('staff-1', $1, 'Desk', '+910000000001', 'SUPER_ADMIN')`, [T]);
  for (const [id, no] of [["f-1", 1001], ["f-2", 1002]] as const)
    await pg.query(`INSERT INTO b2f_freelancers (id, tenant_id, freelancer_no, name, phone, password_hash) VALUES ($1, $2, $3, $4, $5, 'x')`, [id, T, no, `Free ${no}`, `+9198000${no}`]);
});

test("a UPI top-up is credited once, only after staff approve it", async () => {
  let r = await asFreelancer("f-1", "/wallet");
  assert.equal(r.status, 200);
  assert.equal(r.body.balance, 0);
  assert.equal(r.body.note, "Wallet top-up ZB2F1001");

  r = await asFreelancer("f-1", "/wallet/topups", { method: "POST", body: topupForm("5000", "431245678901") });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const topupId = r.body.topupId;
  assert.equal(await walletBalance(db, "f-1"), 0, "nothing is credited before verification");

  // The same UTR cannot be sent twice (by anyone).
  r = await asFreelancer("f-2", "/wallet/topups", { method: "POST", body: topupForm("5000", "431245678901") });
  assert.equal(r.status, 409);
  r = await asFreelancer("f-1", "/wallet/topups", { method: "POST", body: topupForm("50", "999999999999") });
  assert.equal(r.status, 400, "below the minimum");

  r = await admin("/wallet/topups?status=SUBMITTED");
  assert.equal(r.body.topups.length, 1);
  assert.equal(r.body.topups[0].freelancer.code, "ZB2F1001");

  r = await admin(`/wallet/topups/${topupId}/approve`, "POST", {});
  assert.equal(r.status, 200);
  assert.equal(r.body.balance, 5000);
  r = await admin(`/wallet/topups/${topupId}/approve`, "POST", {});
  assert.equal(r.status, 409, "a second approval does nothing");
  assert.equal(await walletBalance(db, "f-1"), 5000);

  r = await asFreelancer("f-1", "/wallet");
  assert.equal(r.body.statement.length, 1);
  assert.equal(r.body.statement[0].type, "TOPUP");
  assert.equal(r.body.topups[0].status, "APPROVED");
});

test("rejecting a top-up needs a reason and credits nothing; staff can correct the amount received", async () => {
  let r = await asFreelancer("f-2", "/wallet/topups", { method: "POST", body: topupForm("2000", "UTR000000001") });
  const bad = r.body.topupId;
  r = await admin(`/wallet/topups/${bad}/reject`, "POST", {});
  assert.equal(r.status, 400);
  r = await admin(`/wallet/topups/${bad}/reject`, "POST", { note: "Not received in the bank" });
  assert.equal(r.status, 200);
  assert.equal(await walletBalance(db, "f-2"), 0);

  r = await asFreelancer("f-2", "/wallet/topups", { method: "POST", body: topupForm("3000", "UTR000000002") });
  r = await admin(`/wallet/topups/${r.body.topupId}/approve`, "POST", { amount: 2500 });
  assert.equal(r.body.balance, 2500);
});

test("approving a quote pays it from the wallet; a low balance keeps the quote open", async () => {
  const big = await quoted("f-2", 4000);
  let r = await fJson("f-2", `/bookings/${big}/action`, { action: "approve" });
  assert.equal(r.status, 402);
  assert.equal(r.body.code, "WALLET_LOW");
  assert.equal(r.body.shortfall, 1500);
  assert.equal((await rows(`SELECT status FROM b2f_booking_requests WHERE id = $1`, [big]))[0].status, "QUOTED");
  assert.equal(await walletBalance(db, "f-2"), 2500);
  assert.equal((await rows(`SELECT count(*) AS n FROM b2f_wallet_txns WHERE request_id = $1`, [big]))[0].n, 0, "no ledger row is left behind");

  const ok = await quoted("f-1", 1234.5);
  r = await fJson("f-1", `/bookings/${ok}/action`, { action: "approve" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "APPROVED");
  assert.equal(await walletBalance(db, "f-1"), 3765.5);

  r = await fJson("f-1", `/bookings/${ok}/action`, { action: "approve" });
  assert.equal(r.status, 409, "approving twice does not pay twice");
  assert.equal(await walletBalance(db, "f-1"), 3765.5);

  r = await asFreelancer("f-1", `/bookings/${ok}`);
  assert.equal(r.body.wallet.paid, 1234.5);
  assert.equal(r.body.wallet.balance, 3765.5);

  // Paid: the freelancer cannot cancel it alone, and staff cannot re-quote it.
  r = await fJson("f-1", `/bookings/${ok}/action`, { action: "cancel" });
  assert.equal(r.status, 409);
  r = await admin(`/bookings/${ok}`, "PATCH", { quotedFare: 999, status: "QUOTED" });
  assert.equal(r.status, 409);
});

test("staff refund a cancelled paid request once, up to the amount paid", async () => {
  const id = await quoted("f-1", 1000);
  await fJson("f-1", `/bookings/${id}/action`, { action: "approve" });
  assert.equal(await walletBalance(db, "f-1"), 2765.5);

  let r = await admin(`/bookings/${id}/refund`, "POST", {});
  assert.equal(r.status, 409, "the request must be cancelled first");
  r = await admin(`/bookings/${id}`, "PATCH", { status: "CANCELLED", message: "Airline schedule change" });
  assert.equal(r.status, 200);
  r = await admin(`/bookings/${id}/refund`, "POST", { amount: 1500 });
  assert.equal(r.status, 400, "more than was paid");
  r = await admin(`/bookings/${id}/refund`, "POST", { amount: 800, note: "₹200 airline cancellation fee" });
  assert.equal(r.status, 200);
  assert.equal(r.body.balance, 3565.5);
  r = await admin(`/bookings/${id}/refund`, "POST", {});
  assert.equal(r.status, 409, "one refund per request");
  r = await admin(`/bookings/${id}`);
  assert.deepEqual([r.body.wallet.paid, r.body.wallet.refunded], [1000, 800]);
});

test("adjustments never take the balance below zero; quotes are free when wallet payment is off", async () => {
  let r = await admin("/freelancers/f-2/wallet/adjust", "POST", { amount: -3000, note: "Correction" });
  assert.equal(r.status, 409);
  r = await admin("/freelancers/f-2/wallet/adjust", "POST", { amount: 100 });
  assert.equal(r.status, 400, "a reason is required");
  r = await admin("/freelancers/f-2/wallet/adjust", "POST", { amount: -500, note: "Duplicate top-up" });
  assert.equal(r.body.balance, 2000);
  r = await admin("/wallet/balances");
  assert.equal(r.body.total, 5565.5);

  await admin("/settings", "PUT", { walletPayQuotes: false });
  const id = await quoted("f-2", 9000);
  r = await fJson("f-2", `/bookings/${id}/action`, { action: "approve" });
  assert.equal(r.status, 200);
  assert.equal(await walletBalance(db, "f-2"), 2000);
  await admin("/settings", "PUT", { walletPayQuotes: true });
});

test("concurrent debits cannot overdraw the wallet", async () => {
  await applyWalletTxn(db, { tenantId: T, freelancerId: "f-3", type: "ADJUSTMENT", amount: 1000, note: "seed" });
  const results = await Promise.all([1, 2, 3].map((i) => applyWalletTxn(db, { tenantId: T, freelancerId: "f-3", type: "BOOKING", amount: -400, requestId: `r-c${i}` })));
  assert.equal(results.filter((r) => r.ok).length, 2);
  assert.equal(await walletBalance(db, "f-3"), 200);
  const dup = await applyWalletTxn(db, { tenantId: T, freelancerId: "f-3", type: "BOOKING", amount: -100, requestId: "r-c1" });
  assert.equal(dup.ok, false);
  assert.equal(await walletBalance(db, "f-3"), 200);
});
