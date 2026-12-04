import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { jwtVerify } from "jose";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { authRoutes } from "../src/routes/auth.js";
import { normalizePhone, phoneVariants, OTP_MAX_TRIES } from "../src/lib/customer-otp.js";
import { testOutbox } from "../src/lib/sms.js";

const T = "otp-tenant";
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
let env: any;
const app = () => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); await next(); })
  .route("/a", authRoutes);
const post = (path: string, body: unknown, ip = "1.1.1.1") =>
  app().request(`/a${path}`, { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }, env);
const lastCode = () => /^(\d{6}) is your ZamraBooking login code/.exec(testOutbox.at(-1)!.text)![1];

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'OTP', 'otp')`, [T]);
  await pg.query(`INSERT INTO users (id, tenant_id, email, name, phone, role) VALUES ('u-old', $1, 'old@example.com', 'Old Customer', '9847012345', 'CUSTOMER')`, [T]);
  await pg.query(`INSERT INTO users (id, tenant_id, email, name, phone, role) VALUES ('u-agent', $1, 'agent@example.com', 'Agent', '+919800000001', 'AGENT_ADMIN')`, [T]);
});
beforeEach(() => { env = { SESSIONS_KV: memoryKv(), TENANT_CACHE_KV: memoryKv(), JWT_SECRET: "test-secret", ENVIRONMENT: "test", SMS_PROVIDER: "test" }; });

test("phone numbers: Indian 10-digit, 0 / 91 prefixes and international numbers", () => {
  assert.equal(normalizePhone("98466 06766"), "+919846606766");
  assert.equal(normalizePhone("09846606766"), "+919846606766");
  assert.equal(normalizePhone("919846606766"), "+919846606766");
  assert.equal(normalizePhone("+971 50 123 4567"), "+971501234567");
  assert.equal(normalizePhone("00966-55-123-4567"), "+966551234567");
  assert.equal(normalizePhone("12345"), null);
  assert.equal(normalizePhone("5012345678"), null);       // not an Indian mobile, no country code
  assert.ok(phoneVariants("+919846606766").includes("9846606766"));
});

test("new customer: code by SMS, name required, account created, 365-day session", async () => {
  const r = await post("/customer/otp/request", { phone: "98466 06766" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, resendAfter: 30, expiresIn: 600, channel: "sms" });
  assert.equal(testOutbox.at(-1)!.to, "+919846606766");
  const code = lastCode();
  // No name: refused BEFORE the code is used, so the same code still works.
  const noName = await post("/customer/otp/verify", { phone: "9846606766", code });
  assert.equal(noName.status, 400);
  assert.equal((await noName.json() as any).needName, true);
  const v = await post("/customer/otp/verify", { phone: "9846606766", code, name: "  Fathima   K " });
  assert.equal(v.status, 201);
  const d = await v.json() as any;
  assert.equal(d.created, true);
  assert.equal(d.expiresIn, 365 * 86400);
  assert.deepEqual(d.customer, { name: "Fathima K", phone: "+919846606766", email: null });
  const { payload } = await jwtVerify(d.token, new TextEncoder().encode("test-secret"));
  assert.equal(payload.scope, "customer-profile");
  assert.ok(Number(payload.exp) - Number(payload.iat) === 365 * 86400);
  const [u] = (await pg.query(`SELECT name, phone, role, phone_verified FROM users WHERE phone = '+919846606766'`)).rows;
  assert.deepEqual({ ...u, phone_verified: Boolean(u.phone_verified) }, { name: "Fathima K", phone: "+919846606766", role: "CUSTOMER", phone_verified: true });
  // The code works once only.
  assert.equal((await post("/customer/otp/verify", { phone: "9846606766", code, name: "Fathima K" })).status, 401);
  // Sign-in history: a new account is recorded as "register" (docs/crm.md).
  const hist = (await pg.query(`SELECT s.method FROM customer_sign_ins s JOIN users u ON u.id = s.user_id WHERE u.phone = '+919846606766'`)).rows;
  assert.deepEqual(hist.map((h: any) => h.method), ["register"]);
});

test("returning customer saved as a plain 10-digit number: signs in, number normalised", async () => {
  await post("/customer/otp/request", { phone: "+91 98470 12345" });
  const v = await post("/customer/otp/verify", { phone: "9847012345", code: lastCode() });
  assert.equal(v.status, 200);
  const d = await v.json() as any;
  assert.equal(d.created, false);
  assert.equal(d.customer.name, "Old Customer");
  assert.equal(d.customer.email, "old@example.com");
  const hist = (await pg.query(`SELECT method, tenant_id FROM customer_sign_ins WHERE user_id = 'u-old'`)).rows;
  assert.deepEqual(hist.map((h: any) => [h.method, h.tenant_id]), [["otp", T]]);
  assert.equal((await pg.query(`SELECT phone FROM users WHERE id = 'u-old'`)).rows[0].phone, "+919847012345");
});

test("business (agent / staff) numbers are refused", async () => {
  await post("/customer/otp/request", { phone: "9800000001" });
  const v = await post("/customer/otp/verify", { phone: "9800000001", code: lastCode(), name: "X Y" });
  assert.equal(v.status, 409);
});

test("wrong codes: tries counted, then the code is cancelled", async () => {
  await post("/customer/otp/request", { phone: "9846600001" });
  const good = lastCode();
  const wrong = good === "000000" ? "111111" : "000000";
  for (let i = 1; i < OTP_MAX_TRIES; i++) {
    const r = await post("/customer/otp/verify", { phone: "9846600001", code: wrong, name: "Test User" });
    assert.equal(r.status, 401);
    assert.match((await r.json() as any).error, new RegExp(`${OTP_MAX_TRIES - i} tries left`));
  }
  assert.match((await (await post("/customer/otp/verify", { phone: "9846600001", code: wrong, name: "Test User" })).json() as any).error, /Too many wrong codes/);
  assert.equal((await post("/customer/otp/verify", { phone: "9846600001", code: good, name: "Test User" })).status, 401);
});

test("limits: 30 s between codes, 5 per number per hour", async () => {
  const t0 = Date.now();
  assert.equal((await post("/customer/otp/request", { phone: "9846600002" })).status, 200);
  const again = await post("/customer/otp/request", { phone: "9846600002" });
  assert.equal(again.status, 429);
  assert.ok((await again.json() as any).retryAfter <= 30);
  // Pretend the earlier codes were sent long ago, then hit the hourly cap.
  const kv = env.SESSIONS_KV;
  for (let i = 0; i < 4; i++) {
    const k = [...kv.store.keys()].find((x: string) => x.startsWith(`cotp:${T}:`))!;
    kv.store.set(k, JSON.stringify({ ...JSON.parse(kv.store.get(k)), sentAt: t0 - 60_000 }));
    assert.equal((await post("/customer/otp/request", { phone: "9846600002" })).status, 200);
  }
  const k = [...kv.store.keys()].find((x: string) => x.startsWith(`cotp:${T}:`))!;
  kv.store.set(k, JSON.stringify({ ...JSON.parse(kv.store.get(k)), sentAt: t0 - 60_000 }));
  const capped = await post("/customer/otp/request", { phone: "9846600002" });
  assert.equal(capped.status, 429);
  assert.match((await capped.json() as any).error, /in an hour/);
});

test("no SMS provider (production, or not configured): sign-in by code is unavailable, nothing stored", async () => {
  env = { ...env, ENVIRONMENT: "production", SMS_PROVIDER: "test" };   // the test provider never runs in production
  const r = await post("/customer/otp/request", { phone: "9846600003" });
  assert.equal(r.status, 503);
  assert.equal(env.SESSIONS_KV.store.size, 0);
  env = { ...env, ENVIRONMENT: "test", SMS_PROVIDER: undefined };
  assert.equal((await post("/customer/otp/request", { phone: "9846600003" })).status, 503);
});

test("codes are stored only as a hash", async () => {
  await post("/customer/otp/request", { phone: "9846600004" });
  const code = lastCode();
  const stored = [...env.SESSIONS_KV.store.values()].join(" ");
  assert.ok(!stored.includes(code));
});

test("no SMS provider but WhatsApp Cloud API connected: code by WhatsApp template zamra_otp", async () => {
  env = { ...env, ENVIRONMENT: "production", SMS_PROVIDER: undefined };
  await env.TENANT_CACHE_KV.put(`admin_settings:${T}:whatsapp`, JSON.stringify({ enabled: true, provider: "WABA_DIRECT", cloud: { accessToken: "tok", phoneNumberId: "555" } }));
  const real = globalThis.fetch;
  const sent: any[] = [];
  globalThis.fetch = (async (url: string, init: any) => { sent.push({ url, body: JSON.parse(init.body) }); return Response.json({ messages: [{ id: "wamid.1" }] }); }) as any;
  try {
    const r = await post("/customer/otp/request", { phone: "9846600010" });
    assert.equal(r.status, 200);
    assert.equal((await r.json() as any).channel, "whatsapp");
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /\/555\/messages$/);
    assert.equal(sent[0].body.to, "919846600010");
    assert.equal(sent[0].body.template.name, "zamra_otp");
    const code = JSON.stringify(sent[0].body.template.components).match(/"(\d{6})"/)![1];
    const v = await post("/customer/otp/verify", { phone: "9846600010", code, name: "Wa Customer" });
    assert.equal(v.status, 201);
    // WhatsApp refused: no code stored, the customer is told to try again.
    globalThis.fetch = (async () => Response.json({ error: { code: 131026, message: "Receiver incapable" } }, { status: 400 })) as any;
    const bad = await post("/customer/otp/request", { phone: "9846600011" });
    assert.equal(bad.status, 502);
    assert.ok(![...env.SESSIONS_KV.store.keys()].some((k: string) => k.startsWith(`cotp:${T}:+919846600011`)));
  } finally { globalThis.fetch = real; }
});

test("sessions: several devices stay signed in; sign out ends only that device; password-reset style replace ends all", async () => {
  const { saveCustomerSession, customerSessionValid, endCustomerSession, MAX_CUSTOMER_DEVICES } = await import("../src/lib/customer-session.js");
  const signIn = async () => {
    await post("/customer/otp/request", { phone: "9846600020" });
    const d = await (await post("/customer/otp/verify", { phone: "9846600020", code: lastCode(), name: "Multi Device" })).json() as any;
    const { payload } = await jwtVerify(d.token, new TextEncoder().encode("test-secret"));
    return { token: d.token as string, userId: payload.userId as string, sessionId: payload.sessionId as string };
  };
  const phone = await signIn();
  env.SESSIONS_KV.store.forEach((_v: string, k: string) => { if (k.startsWith("cotp")) env.SESSIONS_KV.store.delete(k); });
  const laptop = await signIn();
  const rec = () => env.SESSIONS_KV.get(`session:${phone.userId}`, "json");
  assert.ok(customerSessionValid(await rec(), phone.sessionId), "first device still signed in");
  assert.ok(customerSessionValid(await rec(), laptop.sessionId));
  // Sign out on the laptop only.
  await app().request("/a/logout", { method: "POST", headers: { Authorization: `Bearer ${laptop.token}` } }, env);
  assert.ok(customerSessionValid(await rec(), phone.sessionId));
  assert.ok(!customerSessionValid(await rec(), laptop.sessionId));
  // At most MAX_CUSTOMER_DEVICES: the oldest is dropped.
  for (let i = 0; i < MAX_CUSTOMER_DEVICES; i++) await saveCustomerSession(env.SESSIONS_KV, phone.userId, T, `extra-${i}`, 3600);
  assert.ok(!customerSessionValid(await rec(), phone.sessionId));
  // Replace (password reset): only the new device.
  await saveCustomerSession(env.SESSIONS_KV, phone.userId, T, "after-reset", 3600, { replaceOthers: true });
  assert.ok(!customerSessionValid(await rec(), "extra-4"));
  assert.ok(customerSessionValid(await rec(), "after-reset"));
  // Expired entries don't count; a record from before device lists still works.
  assert.ok(!customerSessionValid({ sessions: [{ id: "x", exp: Date.now() - 1 }] }, "x"));
  assert.ok(customerSessionValid({ sessionId: "legacy" }, "legacy"));
  await endCustomerSession(env.SESSIONS_KV, phone.userId, "after-reset");
  assert.equal(await rec(), null);
});
