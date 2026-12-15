"use client";
// Admin → Manual fares → AKBAR SPLR FARES sheet (docs/akbar-special-sheet.md): a view-only Google Sheet of
// Akbar's special fares (AKB-SPCL, "Akbar groups") seen in customer searches. Zamra replaces the tab every
// 15 minutes (and on "Write sheet now"); nothing is read back from it.
import { useCallback, useEffect, useState } from "react";
import { API, apiHeaders } from "@/lib/api";

type Settings = { enabled: boolean; sheetUrl: string; lastWrite?: { at: string; ok: boolean; rows: number; error?: string } };
type Data = { settings: Settings; counts: { upcoming: number; shown: number }; serviceAccountEmail: string | null };

const card: React.CSSProperties = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: 14, marginBottom: 16, color: "#cbd5e1", fontSize: 13 };
const btn: React.CSSProperties = { background: "#0D4B96", color: "white", border: "none", borderRadius: 8, padding: "8px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer" };
const ghost: React.CSSProperties = { ...btn, background: "transparent", border: "1px solid #334155", color: "#cbd5e1" };
const input: React.CSSProperties = { padding: "7px 10px", borderRadius: 8, border: "1px solid #334155", background: "#020617", color: "#e2e8f0", fontSize: 13 };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function AkbarSpecialSheetPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`${API}/api/admin/flight-sources/akbar-special-sheet`, { headers: apiHeaders() });
    if (!r.ok) return;
    const d = await r.json() as Data;
    setData(d); setForm(d.settings);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function call(path: string, method: string, body: unknown, label: string) {
    setBusy(label); setMsg(null);
    try {
      const r = await fetch(`${API}/api/admin/flight-sources/akbar-special-sheet${path}`, { method, headers: apiHeaders(), body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok && !("rows" in d)) throw new Error(d.error ?? `HTTP ${r.status}`);
      return d;
    } catch (e: any) { setMsg({ ok: false, text: e.message }); return null; } finally { setBusy(""); }
  }
  async function write(force = false) {
    const d = await call("/sync", "POST", { force }, "write");
    if (!d) return;
    if (!d.ok && !force && /already has other data/.test(d.error ?? "")
      && window.confirm(`${d.error}\n\nReplace everything on that tab with the Akbar special fares?`)) return write(true);
    setMsg({ ok: !!d.ok, text: d.ok ? `Sheet written: ${d.rows} Akbar special fare${d.rows === 1 ? "" : "s"}.` : d.error ?? "Couldn't write the sheet." });
    await load();
  }

  if (!data || !form) return null;
  const s = data.settings, last = s.lastWrite;
  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <b style={{ color: "#f1f5f9", fontSize: 14 }}>AKBAR SPLR FARES sheet: {s.enabled ? <span style={{ color: "#86efac" }}>On</span> : <span style={{ color: "#fca5a5" }}>Off</span>}</b>
          <span style={{ marginLeft: 10, color: "#94a3b8" }}>{data.counts.shown} special fare{data.counts.shown === 1 ? "" : "s"} to show</span>
          <div style={{ color: "#94a3b8", marginTop: 4 }}>
            {last ? <>Last written {when(last.at)}: {last.ok ? `${last.rows} rows` : <span style={{ color: "#fca5a5" }}>{last.error}</span>}</> : "Not written yet."}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={ghost} onClick={() => setOpen(!open)}>{open ? "Hide settings" : "Settings"}</button>
          <button style={btn} disabled={!!busy || !s.sheetUrl} onClick={() => void write()}>{busy === "write" ? "Writing…" : "Write sheet now"}</button>
        </div>
      </div>
      {msg && <div style={{ marginTop: 10, color: msg.ok ? "#86efac" : "#fca5a5" }}>{msg.text}</div>}
      {open && (
        <form style={{ marginTop: 12, display: "grid", gap: 10, borderTop: "1px solid #1e293b", paddingTop: 12 }} onSubmit={async (e) => {
          e.preventDefault();
          const d = await call("", "PUT", { enabled: form.enabled, sheetUrl: form.sheetUrl }, "save");
          if (d) { setMsg({ ok: true, text: "Saved." }); await load(); }
        }}>
          <label style={{ display: "grid", gap: 4 }}>Google Sheets link of the AKBAR SPLR FARES tab (a separate sheet, not the group fares sheet)
            <input style={input} value={form.sheetUrl} onChange={(e) => setForm({ ...form, sheetUrl: e.target.value })} placeholder="https://docs.google.com/spreadsheets/d/…/edit?gid=…" />
          </label>
          <label><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Update the sheet every 15 minutes</label>
          <div style={{ color: "#94a3b8", lineHeight: 1.6 }}>
            Google service account: {data.serviceAccountEmail
              ? <>share the sheet with <b style={{ color: "#e2e8f0" }}>{data.serviceAccountEmail}</b> as <b>Editor</b>.</>
              : <span style={{ color: "#fca5a5" }}>not set up (GOOGLE_SERVICE_ACCOUNT_JSON in Cloudflare).</span>}
            <br />The sheet lists Akbar&apos;s special (AKB-SPCL) fares that customers found in website searches: one row per flight and date, price per adult with our markup (as on the website).
            Zamra does no extra Akbar searches, so only routes and dates customers searched appear. Fares not seen for 3 days and past dates drop off.
            <br />It is for viewing only: Zamra replaces the whole tab on every update, so don&apos;t type in it.
          </div>
          <div><button style={btn} disabled={!!busy}>{busy === "save" ? "Saving…" : "Save"}</button></div>
        </form>
      )}
    </div>
  );
}
