import test from "node:test";
import assert from "node:assert/strict";
import { buildPurchaseEvent, normPhone, parseAdsAttribution, publicAdsConfig, saveAdsAttribution, sendPurchaseConversion, sha256Hex } from "../src/lib/ads-tracking.js";

function kv(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } } as any;
}
const booking = { id: "bk-1", tenantId: "t", origin: "CCJ", destination: "DXB", departureDate: new Date("2026-12-20T00:00:00Z"), totalAmount: "18500.00", currency: "INR", contactEmail: " Asha@Example.com ", contactPhone: "98470 12345", adultCount: 1, childCount: 0, infantCount: 0 };

test("the website config never includes the Conversions API token or malformed IDs", () => {
  const c = publicAdsConfig({ enabled: true, ga4Id: "G-ABC1234", metaPixelId: "123456789012", metaCapiToken: "secret", googleAdsId: "bad" });
  assert.equal(c.enabled, true);
  assert.equal((c as any).metaCapiToken, undefined);
  assert.equal((c as any).googleAdsId, undefined);
  assert.equal((c as any).ga4Id, "G-ABC1234");
  assert.deepEqual(publicAdsConfig({ enabled: false, ga4Id: "G-ABC1234" }), { enabled: false });
});

test("attribution needs explicit consent; Meta ids are validated", () => {
  assert.equal(parseAdsAttribution({ consent: false, fbp: "fb.1.1.1" }), null);
  assert.equal(parseAdsAttribution("yes"), null);
  assert.deepEqual(parseAdsAttribution({ consent: true, fbp: "fb.1.1700000000000.123", fbc: "<script>" }), { consent: true, fbp: "fb.1.1700000000000.123" });
});

test("Purchase event: hashed, normalised contact, booking id as event id, route data", async () => {
  const e = await buildPurchaseEvent(booking, { consent: true, fbp: "fb.1.1.2" }, 1_800_000_000_000);
  assert.equal(e.event_id, "bk-1");
  assert.equal(e.event_name, "Purchase");
  assert.deepEqual(e.user_data.em, [await sha256Hex("asha@example.com")]);
  assert.deepEqual(e.user_data.ph, [await sha256Hex("919847012345")]);
  assert.equal(normPhone("+971 50 123 4567"), "971501234567");
  assert.equal(e.custom_data.value, 18500);
  assert.deepEqual(e.custom_data.content_ids, ["CCJ-DXB"]);
  assert.equal(e.custom_data.departing_departure_date, "2026-12-20");
});

test("server Purchase: only with consent, once per booking", async () => {
  const env: any = { TENANT_CACHE_KV: kv({ "admin_settings:t:ads": JSON.stringify({ enabled: true, metaPixelId: "123456789012", metaCapiToken: "tok" }) }) };
  const calls: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body) }); return Response.json({ events_received: 1 }); }) as any;
  try {
    assert.deepEqual(await sendPurchaseConversion(env, booking), { sent: false, reason: "no ads consent" });
    await saveAdsAttribution(env, "t", "bk-1", { consent: true });
    assert.deepEqual(await sendPurchaseConversion(env, booking), { sent: true });
    assert.deepEqual(await sendPurchaseConversion(env, booking), { sent: false, reason: "already sent" });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /graph\.facebook\.com\/v21\.0\/123456789012\/events\?access_token=tok/);
  } finally { globalThis.fetch = real; }
});
