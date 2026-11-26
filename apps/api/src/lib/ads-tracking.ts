// Advertising and retargeting: Google Tag Manager / GA4, Google Ads conversions and
// remarketing, Meta Pixel (browser) and the Meta Conversions API (server). See docs/ads-tracking.md.
//
// Settings (Admin → Settings → Ads & tracking), KV admin_settings:<tenant>:ads:
//   { enabled, gtmId, ga4Id, googleAdsId, googleAdsPurchaseLabel, googleAdsLeadLabel,
//     metaPixelId, metaCapiToken (server only), metaTestEventCode }
//
// Nothing loads on the website until the visitor accepts the cookie banner (analytics and
// ads are separate choices; Global Privacy Control counts as "no ads"). The server-side
// Purchase event is sent only for bookings whose visitor accepted ads cookies: the website
// sends ads: { consent, fbp, fbc } with the booking, kept 14 days in KV ads_attr:<tenant>:<booking>.

import type { Env } from "../types.js";

export interface AdsSettings {
  enabled: boolean;
  gtmId?: string;
  ga4Id?: string;
  googleAdsId?: string;
  googleAdsPurchaseLabel?: string;
  googleAdsLeadLabel?: string;
  metaPixelId?: string;
  metaCapiToken?: string;
  metaTestEventCode?: string;
}

export interface AdsAttribution { consent: boolean; fbp?: string; fbc?: string; sourceUrl?: string }

const settingsKey = (t: string) => `admin_settings:${t}:ads`;
const attrKey = (t: string, bookingId: string) => `ads_attr:${t}:${bookingId}`;
const META_GRAPH = "https://graph.facebook.com/v21.0";

export const ID_PATTERNS = {
  gtmId: /^GTM-[A-Z0-9]{4,12}$/,
  ga4Id: /^G-[A-Z0-9]{4,15}$/,
  googleAdsId: /^AW-\d{6,15}$/,
  metaPixelId: /^\d{8,20}$/,
};

export async function getAdsSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<AdsSettings> {
  const raw = await env.TENANT_CACHE_KV.get(settingsKey(tenantId)).catch(() => null);
  try { return { enabled: false, ...(raw ? JSON.parse(raw) as Partial<AdsSettings> : {}) } as AdsSettings; } catch { return { enabled: false }; }
}

export async function saveAdsSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, s: AdsSettings) {
  await env.TENANT_CACHE_KV.put(settingsKey(tenantId), JSON.stringify(s));
}

// What the website may see: IDs only, never the Conversions API token.
export function publicAdsConfig(s: AdsSettings) {
  if (!s.enabled) return { enabled: false as const };
  const pick = (v: string | undefined, re: RegExp) => (v && re.test(v) ? v : undefined);
  return {
    enabled: true as const,
    gtmId: pick(s.gtmId, ID_PATTERNS.gtmId),
    ga4Id: pick(s.ga4Id, ID_PATTERNS.ga4Id),
    googleAdsId: pick(s.googleAdsId, ID_PATTERNS.googleAdsId),
    googleAdsPurchaseLabel: s.googleAdsPurchaseLabel || undefined,
    googleAdsLeadLabel: s.googleAdsLeadLabel || undefined,
    metaPixelId: pick(s.metaPixelId, ID_PATTERNS.metaPixelId),
  };
}

// ── Booking attribution (consent + Meta browser ids) ────────────────────────
export function parseAdsAttribution(v: unknown): AdsAttribution | null {
  if (!v || typeof v !== "object") return null;
  const a = v as Record<string, unknown>;
  if (a.consent !== true) return null;
  const clean = (x: unknown, re: RegExp) => (typeof x === "string" && x.length <= 300 && re.test(x) ? x : undefined);
  const fbp = clean(a.fbp, /^fb\.\d\.\d+\.\d+$/);
  const fbc = clean(a.fbc, /^fb\.\d\.\d+\.[\w-]+$/);
  const sourceUrl = clean(a.sourceUrl, /^https:\/\/[^\s]+$/);
  return { consent: true, ...(fbp ? { fbp } : {}), ...(fbc ? { fbc } : {}), ...(sourceUrl ? { sourceUrl } : {}) };
}

export async function saveAdsAttribution(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, bookingId: string, a: AdsAttribution) {
  await env.TENANT_CACHE_KV.put(attrKey(tenantId, bookingId), JSON.stringify(a), { expirationTtl: 14 * 86_400 });
}

// ── Meta Conversions API ─────────────────────────────────────────────────────

export async function sha256Hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Meta's normalisation: email lower-case trimmed; phone digits with country code.
export const normEmail = (e: string) => e.trim().toLowerCase();
export const normPhone = (p: string) => {
  const d = p.replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d.replace(/^00/, "");
};

interface PurchaseBooking {
  id: string; tenantId: string; origin: string; destination: string; departureDate: Date | string;
  totalAmount: string | number; currency: string; contactEmail: string | null; contactPhone: string | null;
  adultCount: number; childCount: number; infantCount: number;
}

export async function buildPurchaseEvent(b: PurchaseBooking, a: AdsAttribution, now = Date.now()) {
  const user: Record<string, unknown> = {};
  if (b.contactEmail) user.em = [await sha256Hex(normEmail(b.contactEmail))];
  if (b.contactPhone) user.ph = [await sha256Hex(normPhone(b.contactPhone))];
  if (a.fbp) user.fbp = a.fbp;
  if (a.fbc) user.fbc = a.fbc;
  user.external_id = [await sha256Hex(`booking:${b.id}`)];
  const dep = new Date(b.departureDate).toISOString().slice(0, 10);
  return {
    event_name: "Purchase",
    event_time: Math.floor(now / 1000),
    event_id: b.id,                      // the website's Purchase event uses the same id: Meta keeps one
    action_source: "website",
    ...(a.sourceUrl ? { event_source_url: a.sourceUrl } : {}),
    user_data: user,
    custom_data: {
      currency: b.currency, value: Number(b.totalAmount),
      content_type: "flight", content_ids: [`${b.origin}-${b.destination}`],
      origin_airport: b.origin, destination_airport: b.destination, departing_departure_date: dep,
      num_adults: b.adultCount, num_children: b.childCount, num_infants: b.infantCount,
    },
  };
}

// Server-side Purchase for a paid booking. Once per booking; only with ads consent. Never throws.
export async function sendPurchaseConversion(env: Env, b: PurchaseBooking) {
  try {
    const s = await getAdsSettings(env, b.tenantId);
    if (!s.enabled || !s.metaPixelId || !s.metaCapiToken) return { sent: false, reason: "not configured" };
    const raw = await env.TENANT_CACHE_KV.get(attrKey(b.tenantId, b.id)).catch(() => null);
    const attr = raw ? parseAdsAttribution(JSON.parse(raw)) : null;
    if (!attr) return { sent: false, reason: "no ads consent" };
    const onceKey = `ads_sent:${b.tenantId}:purchase:${b.id}`;
    if (await env.TENANT_CACHE_KV.get(onceKey).catch(() => null)) return { sent: false, reason: "already sent" };
    const res = await fetch(`${META_GRAPH}/${encodeURIComponent(s.metaPixelId)}/events?access_token=${encodeURIComponent(s.metaCapiToken)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: [await buildPurchaseEvent(b, attr)], ...(s.metaTestEventCode ? { test_event_code: s.metaTestEventCode } : {}) }),
    });
    if (!res.ok) {
      console.error(`[meta-capi] Purchase ${b.id} HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
      return { sent: false, reason: `HTTP ${res.status}` };
    }
    await env.TENANT_CACHE_KV.put(onceKey, "1", { expirationTtl: 30 * 86_400 }).catch(() => {});
    return { sent: true };
  } catch (err) {
    console.error(`[meta-capi] Purchase ${b.id}`, err);
    return { sent: false, reason: "error" };
  }
}
