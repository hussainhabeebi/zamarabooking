import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeWaPhone, resolveWaCloudConfig, sendWaNotification, templateComponents, verifyMetaSignature,
  isWaOptedOut, setWaOptOut, STOP_WORDS, DEFAULT_TEMPLATES,
} from "../src/lib/whatsapp-cloud.js";
import { fareDropPrices, fareDropWhatsApp, mlRoute, type FareAlert } from "../src/lib/fare-insights.js";
import { sendCustomerWhatsApp } from "../src/lib/customer-notify.js";

function kv(init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return {
    m,
    get: async (k: string, t?: string) => { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { m.set(k, v); },
    delete: async (k: string) => { m.delete(k); },
  } as any;
}
async function withFetch(handler: (url: string, init: any) => Response, fn: (calls: { url: string; body: any }[]) => Promise<void>) {
  const real = globalThis.fetch;
  const calls: { url: string; body: any }[] = [];
  globalThis.fetch = (async (url: string, init: any) => { calls.push({ url, body: init?.body ? JSON.parse(init.body) : null }); return handler(url, init); }) as any;
  try { await fn(calls); } finally { globalThis.fetch = real; }
}
const cfg = { accessToken: "tok", phoneNumberId: "555", apiVersion: "v21.0", defaultCountryCode: "91", templates: DEFAULT_TEMPLATES };

test("normalizeWaPhone: E.164 digits for the Cloud API", () => {
  assert.equal(normalizeWaPhone("+971 50 123 4567"), "971501234567");
  assert.equal(normalizeWaPhone("98470 12345"), "919847012345");
  assert.equal(normalizeWaPhone("09847012345"), "919847012345");
  assert.equal(normalizeWaPhone("00971501234567"), "971501234567");
  assert.equal(normalizeWaPhone("501234567", "971"), "501234567");
  assert.equal(normalizeWaPhone("abc"), null);
});

test("resolveWaCloudConfig: tenant settings, platform secrets, Leadvyne and switched off", async () => {
  const env: any = { TENANT_CACHE_KV: kv({
    "admin_settings:direct:whatsapp": { enabled: true, provider: "WABA_DIRECT", cloud: { accessToken: "t1", phoneNumberId: "111" }, defaultCountryCode: "971", templates: { fare_drop: { name: "my_drop", language: "en" } } },
    "admin_settings:lv:whatsapp": { enabled: true, provider: "LEADVYNE" },
    "admin_settings:off:whatsapp": { enabled: false, provider: "WABA_DIRECT", cloud: { accessToken: "t1", phoneNumberId: "111" } },
  }) };
  const d = await resolveWaCloudConfig(env, "direct");
  assert.equal(d?.accessToken, "t1");
  assert.equal(d?.defaultCountryCode, "971");
  assert.deepEqual(d?.templates.fare_drop, { name: "my_drop", language: "en" });
  assert.equal(d?.templates.otp.name, "zamra_otp");
  assert.equal(await resolveWaCloudConfig(env, "lv"), null);
  assert.equal(await resolveWaCloudConfig(env, "off"), null);
  assert.equal(await resolveWaCloudConfig(env, "none"), null);
  env.WHATSAPP_CLOUD_ACCESS_TOKEN = "plat"; env.WHATSAPP_PHONE_NUMBER_ID = "999";
  assert.equal((await resolveWaCloudConfig(env, "none"))?.phoneNumberId, "999");
  assert.equal(await resolveWaCloudConfig(env, "lv"), null);
});

test("sendWaNotification sends the template, and plain text when the template is rejected", async () => {
  const template = { key: "fare_drop" as const, bodyParams: ["കാലിക്കറ്റ്–ദുബായ്", "Sun, 20 Dec", "₹20,000", "₹18,500", "₹1,500"], buttonUrlParam: "search?x=1" };
  await withFetch(() => Response.json({ messages: [{ id: "wamid.1" }] }), async (calls) => {
    const r = await sendWaNotification(cfg, "+91 98470 12345", { text: "hi", template });
    assert.deepEqual(r, { ok: true, id: "wamid.1", mode: "template" });
    assert.equal(calls[0]!.url, "https://graph.facebook.com/v21.0/555/messages");
    assert.equal(calls[0]!.body.to, "919847012345");
    assert.equal(calls[0]!.body.template.name, "zamra_fare_drop_ml");
    assert.equal(calls[0]!.body.template.language.code, "ml");
    assert.deepEqual(calls[0]!.body.template.components[1], { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "search?x=1" }] });
  });
  let n = 0;
  await withFetch(() => (n++ === 0
    ? Response.json({ error: { message: "Template name does not exist", code: 132001 } }, { status: 404 })
    : Response.json({ messages: [{ id: "wamid.2" }] })), async (calls) => {
    const r = await sendWaNotification(cfg, "+971501234567", { text: "fallback text", template });
    assert.equal(r.ok, true);
    assert.equal(r.mode, "text");
    assert.equal(calls[1]!.body.type, "text");
    assert.equal(calls[1]!.body.text.body, "fallback text");
  });
});

test("templateComponents flattens new lines (Meta rejects them in parameters)", () => {
  const c = templateComponents({ key: "booking_confirmation", bodyParams: ["a\nb", ""] }) as any[];
  assert.deepEqual(c[0].parameters, [{ type: "text", text: "a b" }, { type: "text", text: "-" }]);
});

test("fare drop message: old price, new price, saving in Malayalam", () => {
  const alert: FareAlert = { id: "a1", tenantId: "t", origin: "CCJ", destination: "DXB", date: "2026-12-20", currency: "INR", targetPrice: 19000, seenPrice: 20000, email: null, phone: "+919847012345", createdAt: 0, lastPrice: null, notifications: 0 };
  assert.equal(mlRoute("CCJ", "DXB"), "കാലിക്കറ്റ്–ദുബായ്");
  assert.equal(mlRoute("XYZ", "DXB"), "XYZ–ദുബായ്");
  assert.deepEqual(fareDropPrices(alert, 18500), { oldPrice: 20000, newPrice: 18500, saving: 1500 });
  assert.deepEqual(fareDropPrices({ ...alert, lastPrice: 19000 }, 18500).oldPrice, 19000);
  const text = fareDropWhatsApp(alert, 18500, { book: "https://zamrabooking.com/search?a=1", stop: "https://api/stop" });
  assert.match(text, /സന്തോഷവാർത്ത/);
  assert.match(text, /പഴയ നിരക്ക്: ₹20,000/);
  assert.match(text, /നിലവിലെ നിരക്ക്: \*₹18,500\*/);
  assert.match(text, /നിങ്ങൾക്ക് ലാഭം ₹1,500/);
  assert.match(text, /Book Now: https:\/\/zamrabooking.com\/search\?a=1/);
});

test("opt-out: STOP blocks price alerts but not booking messages", async () => {
  const env: any = { TENANT_CACHE_KV: kv({ "admin_settings:t:whatsapp": { enabled: true, provider: "WABA_DIRECT", cloud: { accessToken: "t", phoneNumberId: "1" } } }) };
  assert.ok(STOP_WORDS.test("STOP"));
  assert.ok(STOP_WORDS.test(" stop. "));
  assert.ok(!STOP_WORDS.test("please don't stop"));
  await setWaOptOut(env, "+919847012345", true);
  assert.equal(await isWaOptedOut(env, "9847012345"), true);
  await withFetch(() => Response.json({ messages: [{ id: "wamid.9" }] }), async (calls) => {
    const alert = await sendCustomerWhatsApp(env, {} as any, "t", { phone: "+919847012345", text: "drop", promotional: true });
    assert.equal(alert.ok, false);
    assert.equal(calls.length, 0);
    const booking = await sendCustomerWhatsApp(env, {} as any, "t", { phone: "+919847012345", text: "booked" });
    assert.deepEqual(booking, { ok: true, via: "cloud", id: "wamid.9" });
  });
  await setWaOptOut(env, "+919847012345", false);
  assert.equal(await isWaOptedOut(env, "+919847012345"), false);
});

test("verifyMetaSignature checks X-Hub-Signature-256", async () => {
  const body = '{"object":"whatsapp_business_account"}';
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("app-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hex = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(await verifyMetaSignature("app-secret", body, `sha256=${hex}`), true);
  assert.equal(await verifyMetaSignature("other", body, `sha256=${hex}`), false);
  assert.equal(await verifyMetaSignature("app-secret", body, null), false);
});
