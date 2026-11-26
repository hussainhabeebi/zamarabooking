"use client";
import { useEffect, useState } from "react";
import { adminApi } from "../../../lib/files";
import { ui } from "../../../lib/ui";

// Ads & tracking: Google Tag Manager / GA4, Google Ads (conversions + remarketing), Meta Pixel and
// the Meta Conversions API. The website loads them only after the visitor accepts cookies.
type Ads = {
  enabled: boolean; gtmId: string; ga4Id: string; googleAdsId: string; googleAdsPurchaseLabel: string; googleAdsLeadLabel: string;
  metaPixelId: string; metaCapiToken: string; metaCapiTokenSet?: boolean; metaTestEventCode: string;
};
const EMPTY: Ads = { enabled: false, gtmId: "", ga4Id: "", googleAdsId: "", googleAdsPurchaseLabel: "", googleAdsLeadLabel: "", metaPixelId: "", metaCapiToken: "", metaTestEventCode: "" };

export default function AdsSettings() {
  const [s, setS] = useState<Ads | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { adminApi<Partial<Ads>>("/api/admin/settings/ads").then((d) => setS({ ...EMPTY, ...d } as Ads)).catch((e) => setError(e.message)); }, []);
  if (!s) return error ? <div style={ui.err}>{error}</div> : <div style={{ color: "#64748b", fontSize: 13 }}>Loading…</div>;

  async function save() {
    setBusy(true); setMsg(""); setError("");
    try {
      const { metaCapiTokenSet, ...body } = s!;
      await adminApi("/api/admin/settings/ads", { method: "PUT", body: JSON.stringify(body) });
      setMsg("Saved — the website picks it up within 5 minutes.");
      setS({ ...s!, metaCapiToken: "", metaCapiTokenSet: metaCapiTokenSet || Boolean(s!.metaCapiToken) });
    } catch (e) { setError(e instanceof Error ? e.message : "Save failed"); } finally { setBusy(false); }
  }
  const field = (k: keyof Ads, label: string, placeholder: string, hint?: string, secret = false) => (
    <label style={ui.label}>{label}
      <input style={ui.input} type={secret ? "password" : "text"} autoComplete="off" value={String(s[k] ?? "")} placeholder={placeholder}
        onChange={(e) => setS({ ...s, [k]: e.target.value })} />
      {hint && <span style={{ ...ui.muted, fontWeight: 400 }}>{hint}</span>}
    </label>
  );

  return (
    <div>
      <div style={{ marginBottom: 14, padding: "10px 12px", borderRadius: 8, background: "rgba(14,165,233,.12)", border: "1px solid #0369a1", color: "#bae6fd", fontSize: 13, lineHeight: 1.6 }}>
        When this is on, the website shows a cookie banner. Analytics and advertising tags load only for visitors who accept them.
        Events sent: search, fare chosen, checkout started, fare alert, purchase. Each one includes the route and destination, so you can build
        audiences such as “searched Calicut → Dubai, didn’t book” in Meta and Google Ads. See docs/ads-tracking.md.
      </div>
      <label style={{ ...ui.text, display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Turn on tracking (cookie banner + tags)
      </label>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
        {field("ga4Id", "GA4 measurement ID", "G-XXXXXXXXXX")}
        {field("gtmId", "Google Tag Manager container", "GTM-XXXXXXX", "Optional. Tags in GTM must use Consent Mode.")}
        {field("googleAdsId", "Google Ads tag ID", "AW-123456789", "Remarketing + conversions")}
        {field("googleAdsPurchaseLabel", "Google Ads purchase conversion label", "AbCdEfGhIj")}
        {field("googleAdsLeadLabel", "Google Ads fare-alert conversion label", "optional")}
        {field("metaPixelId", "Meta Pixel ID", "123456789012345")}
        {field("metaCapiToken", "Meta Conversions API token", s.metaCapiTokenSet ? "Saved — leave blank to keep" : "EAAB…", "Server-side Purchase events (Events Manager → Settings → Generate access token).", true)}
        {field("metaTestEventCode", "Meta test event code", "TEST12345", "Only while testing in Events Manager; clear it afterwards.")}
      </div>
      {error && <div style={{ ...ui.err, marginTop: 12 }}>{error}</div>}
      <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 14 }}>
        <button type="button" onClick={save} disabled={busy} style={ui.btn}>{busy ? "Saving…" : "Save ads & tracking"}</button>
        {msg && <span style={{ color: "#4ade80", fontSize: 13 }}>{msg}</span>}
      </div>
    </div>
  );
}
