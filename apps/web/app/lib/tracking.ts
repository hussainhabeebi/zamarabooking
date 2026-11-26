// Website analytics + advertising events (GTM / GA4, Google Ads, Meta Pixel), only after
// cookie consent. The banner and script loading live in components/Tracking.tsx; the IDs
// come from Admin → Settings → Ads & tracking (GET /api/analytics/ads-config).
//
// Journey events, each with the route so Meta / Google audiences can be built per
// route and destination (docs/ads-tracking.md):
//   search · view_item (fare chosen) · begin_checkout · generate_lead (fare alert) · purchase

export const CONSENT_KEY = "zb_consent";
export const CONSENT_EVENT = "zb:consent";
export const OPEN_SETTINGS_EVENT = "zb:cookie-settings";

export interface Consent { analytics: boolean; ads: boolean; at: string }

export interface AdsConfig {
  enabled: boolean;
  gtmId?: string; ga4Id?: string; googleAdsId?: string;
  googleAdsPurchaseLabel?: string; googleAdsLeadLabel?: string; metaPixelId?: string;
}

type Win = Window & {
  dataLayer?: unknown[];
  gtag?: (...a: unknown[]) => void;
  fbq?: ((...a: unknown[]) => void) & { callMethod?: unknown; queue?: unknown[] };
  __zbAds?: AdsConfig;
  __zbReady?: boolean;                       // tags set up (components/Tracking.tsx)
  __zbQueue?: [string, FlightEvent][];       // events from before that
};

export function readConsent(): Consent | null {
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Consent;
    return typeof c.analytics === "boolean" && typeof c.ads === "boolean" ? c : null;
  } catch {
    return null;
  }
}

export function saveConsent(analytics: boolean, ads: boolean): Consent {
  const c: Consent = { analytics, ads, at: new Date().toISOString() };
  try { localStorage.setItem(CONSENT_KEY, JSON.stringify(c)); } catch {}
  try { document.cookie = `${CONSENT_KEY}=${analytics ? "a" : ""}${ads ? "m" : ""}-; Max-Age=${60 * 60 * 24 * 180}; Path=/; SameSite=Lax; Secure`; } catch {}
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: c }));
  return c;
}

// Global Privacy Control: treated as "no advertising cookies".
export const gpcOn = () => typeof navigator !== "undefined" && (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;

const cookie = (name: string) => {
  try { return document.cookie.split("; ").find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1); } catch { return undefined; }
};

// Sent with the booking so the server-side Purchase (Meta Conversions API) matches this visitor.
export function adsAttribution() {
  const c = typeof window === "undefined" ? null : readConsent();
  if (!c?.ads) return undefined;
  return { consent: true, fbp: cookie("_fbp"), fbc: cookie("_fbc"), sourceUrl: `${location.origin}${location.pathname}` };
}

export interface FlightEvent {
  origin: string; destination: string; departureDate?: string; returnDate?: string;
  adults?: number; children?: number; infants?: number;
  value?: number; currency?: string; bookingId?: string;
}

const META_EVENT: Record<string, string> = {
  search: "Search", view_item: "ViewContent", begin_checkout: "InitiateCheckout", generate_lead: "Lead", purchase: "Purchase",
};

function daysUntil(d?: string) {
  if (!d) return undefined;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.round((t - Date.now()) / 86_400_000));
}

// Safe to call anywhere: does nothing until consent was given and the tags loaded.
export function track(name: keyof typeof META_EVENT, f: FlightEvent) {
  if (typeof window === "undefined") return;
  const w = window as Win;
  const consent = readConsent();
  if (!consent || (!consent.analytics && !consent.ads)) return;
  if (!w.__zbReady) { (w.__zbQueue ??= []).push([name, f]); return; }
  const route = `${f.origin}-${f.destination}`;
  const params = {
    origin: f.origin, destination: f.destination, route,
    departure_date: f.departureDate, return_date: f.returnDate, days_to_departure: daysUntil(f.departureDate),
    travellers: (f.adults ?? 1) + (f.children ?? 0) + (f.infants ?? 0),
    ...(f.value ? { value: f.value, currency: f.currency } : {}),
  };
  w.dataLayer?.push({ event: `zb_${name}`, ...params, ...(f.bookingId ? { transaction_id: f.bookingId } : {}) });
  if (w.gtag) {
    const items = [{ item_id: route, item_name: `${f.origin} → ${f.destination}`, item_category: "flight", item_category2: f.destination, ...(f.value ? { price: f.value } : {}) }];
    if (name === "search") w.gtag("event", "search", { search_term: route, ...params });
    else if (name === "purchase") w.gtag("event", "purchase", { transaction_id: f.bookingId, items, ...params });
    else w.gtag("event", name, { items, ...params });
    const ads = w.__zbAds;
    if (consent.ads && ads?.googleAdsId) {
      // Google Ads dynamic remarketing (flights) + conversions.
      w.gtag("event", name === "search" ? "view_search_results" : name, { send_to: ads.googleAdsId, origin: f.origin, destination: f.destination, start_date: f.departureDate, ...(f.value ? { value: f.value, currency: f.currency } : {}) });
      if (name === "purchase" && ads.googleAdsPurchaseLabel) w.gtag("event", "conversion", { send_to: `${ads.googleAdsId}/${ads.googleAdsPurchaseLabel}`, value: f.value, currency: f.currency, transaction_id: f.bookingId });
      if (name === "generate_lead" && ads.googleAdsLeadLabel) w.gtag("event", "conversion", { send_to: `${ads.googleAdsId}/${ads.googleAdsLeadLabel}` });
    }
  }
  if (consent.ads && w.fbq) {
    const custom = {
      content_type: "flight", content_ids: [route], origin_airport: f.origin, destination_airport: f.destination,
      departing_departure_date: f.departureDate, returning_departure_date: f.returnDate,
      num_adults: f.adults, num_children: f.children, num_infants: f.infants,
      ...(f.value ? { value: f.value, currency: f.currency } : {}),
    };
    // Purchase uses the booking id as event id: the server-side (Conversions API) copy is deduplicated.
    w.fbq("track", META_EVENT[name], custom, f.bookingId ? { eventID: f.bookingId } : undefined);
  }
}

export function flushQueuedEvents() {
  const w = window as Win;
  w.__zbReady = true;
  const q = w.__zbQueue ?? [];
  w.__zbQueue = [];
  for (const [name, f] of q) track(name as keyof typeof META_EVENT, f);
}
