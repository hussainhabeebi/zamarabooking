"use client";

// Cookie consent banner + Google tag / GTM / Meta Pixel, loaded only after consent.
// Google Consent Mode v2: everything defaults to "denied" and is granted per choice.
// No banner (and nothing loaded) while Admin → Settings → Ads & tracking is off.

import { useEffect, useState } from "react";
import { CONSENT_EVENT, OPEN_SETTINGS_EVENT, flushQueuedEvents, gpcOn, readConsent, saveConsent, type AdsConfig, type Consent } from "../lib/tracking";

const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";

type Win = Window & { dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void; fbq?: any; _fbq?: any; __zbAds?: AdsConfig; __zbLoaded?: Record<string, boolean> };

function addScript(src: string) {
  const s = document.createElement("script");
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

function setUpTags(cfg: AdsConfig, c: Consent) {
  const w = window as Win;
  w.__zbAds = cfg;
  const loaded = (w.__zbLoaded ??= {});
  w.dataLayer = w.dataLayer ?? [];
  if (!w.gtag) {
    w.gtag = function gtag() { w.dataLayer!.push(arguments); };   // eslint-disable-line prefer-rest-params
    w.gtag("consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "denied", wait_for_update: 500 });
  }
  w.gtag("consent", "update", {
    analytics_storage: c.analytics ? "granted" : "denied",
    ad_storage: c.ads ? "granted" : "denied",
    ad_user_data: c.ads ? "granted" : "denied",
    ad_personalization: c.ads ? "granted" : "denied",
  });

  const gtagId = (c.analytics && cfg.ga4Id) || (c.ads && cfg.googleAdsId);
  if (gtagId && !loaded.gtag) {
    loaded.gtag = true;
    addScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gtagId)}`);
    w.gtag("js", new Date());
  }
  if (c.analytics && cfg.ga4Id && !loaded.ga4) { loaded.ga4 = true; w.gtag("config", cfg.ga4Id, { anonymize_ip: true }); }
  if (c.ads && cfg.googleAdsId && !loaded.ads) { loaded.ads = true; w.gtag("config", cfg.googleAdsId, { allow_enhanced_conversions: true }); }
  if (cfg.gtmId && !loaded.gtm && (c.analytics || c.ads)) {
    loaded.gtm = true;
    w.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
    addScript(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(cfg.gtmId)}`);
  }
  if (c.ads && cfg.metaPixelId && !loaded.meta) {
    loaded.meta = true;
    const n: any = function (...args: unknown[]) { n.callMethod ? n.callMethod(...args) : n.queue.push(args); };
    n.push = n; n.loaded = true; n.version = "2.0"; n.queue = [];
    w.fbq = w.fbq ?? n; w._fbq = w._fbq ?? n;
    addScript("https://connect.facebook.net/en_US/fbevents.js");
    w.fbq("init", cfg.metaPixelId);
    w.fbq("track", "PageView");
  }
  flushQueuedEvents();
}

export default function Tracking() {
  const [cfg, setCfg] = useState<AdsConfig | null>(null);
  const [show, setShow] = useState(false);
  const [custom, setCustom] = useState(false);
  const [analytics, setAnalytics] = useState(true);
  const [ads, setAds] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API}/api/analytics/ads-config`, { headers: { "x-tenant-slug": "zamra" } })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((d: AdsConfig) => {
        if (cancelled || !d.enabled) return;
        setCfg(d);
        const c = readConsent();
        if (c) setUpTags(d, c);
        else setShow(true);
      })
      .catch(() => {});
    const open = () => { const c = readConsent(); setAnalytics(c?.analytics ?? true); setAds(c?.ads ?? !gpcOn()); setCustom(true); setShow(true); };
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => { cancelled = true; window.removeEventListener(OPEN_SETTINGS_EVENT, open); };
  }, []);

  useEffect(() => {
    const on = (e: Event) => { if (cfg) setUpTags(cfg, (e as CustomEvent<Consent>).detail); };
    window.addEventListener(CONSENT_EVENT, on);
    return () => window.removeEventListener(CONSENT_EVENT, on);
  }, [cfg]);

  if (!cfg || !show) return null;

  const choose = (a: boolean, m: boolean) => {
    const withdrawn = readConsent();
    saveConsent(a, m);
    setShow(false);
    // Turning a choice off: reload so the tags that were running stop.
    if (withdrawn && ((withdrawn.analytics && !a) || (withdrawn.ads && !m))) location.reload();
  };
  const gpc = gpcOn();

  return (
    <div role="dialog" aria-live="polite" aria-label="Cookie choices" style={{
      position: "fixed", left: 12, right: 12, bottom: 12, zIndex: 1000, maxWidth: 560, margin: "0 auto",
      background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, boxShadow: "0 10px 30px rgba(15,23,42,.18)",
      padding: 16, fontSize: 13, color: "#334155",
    }}>
      <b style={{ fontSize: 14, color: "#0f172a" }}>Cookies on ZamraBooking</b>
      <p style={{ margin: "6px 0 10px" }}>
        We use cookies to measure our website and, with your permission, to show you relevant ZamraBooking offers on
        Google, Facebook and Instagram based on the routes you search. See our <a href="/privacy" style={{ color: "#0D4B96" }}>privacy policy</a>.
      </p>
      {custom && (
        <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>
          <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked disabled /> Necessary (always on)</label>
          <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} /> Analytics (Google Analytics)</label>
          <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={ads} onChange={(e) => setAds(e.target.checked)} /> Advertising (Google Ads, Meta)</label>
          {gpc && <small style={{ color: "#64748b" }}>Your browser sends Global Privacy Control, so advertising is off unless you tick it.</small>}
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {custom
          ? <button type="button" onClick={() => choose(analytics, ads)} style={btn(true)}>Save choices</button>
          : <button type="button" onClick={() => choose(true, !gpc)} style={btn(true)}>Accept{gpc ? " analytics" : " all"}</button>}
        <button type="button" onClick={() => choose(false, false)} style={btn(false)}>Reject</button>
        {!custom && <button type="button" onClick={() => { setAds(!gpc); setCustom(true); }} style={btn(false)}>Choose</button>}
      </div>
    </div>
  );
}

const btn = (primary: boolean): React.CSSProperties => ({
  background: primary ? "#0D4B96" : "#fff", color: primary ? "#fff" : "#0f172a",
  border: `1px solid ${primary ? "#0D4B96" : "#cbd5e1"}`, borderRadius: 999, padding: "8px 16px", fontWeight: 700, fontSize: 13, cursor: "pointer",
});
