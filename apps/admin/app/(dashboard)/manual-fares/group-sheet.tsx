"use client";
// Admin → Manual fares → Group fares sheet (docs/group-sheet.md): the client's Google Sheet of group fares.
// Zamra reads it every 15 minutes (and on "Sync sheet now" or the sheet's own "Update website now" menu), fills missing flight numbers / times from the airline schedule (in red in the
// sheet), lists typed values that differ from the schedule for Accept / Keep mine, and imports the rows as
// group fares.
import { useCallback, useEffect, useState } from "react";
import { API, apiHeaders } from "@/lib/api";

type Settings = { enabled: boolean; sheetUrl: string; autoPublish: boolean; flightCheck: boolean; defaultSeats: number;
  infantFareMode?: "free" | "fixed" | "percent"; infantFareValue?: number; infantFareByAirline?: Record<string, number>;
  lastSync?: { at: string; ok: boolean; rows: number; imported: number; deactivated: number; filled: number; mismatches: number; notFound: number; skipped: number; errors: string[]; relinked?: number; published?: number; unpublished?: number } };
type Check = { id: string; sheetRow: number | null; origin: string; destination: string; travelDate: string; airline: string | null;
  sheetFlightNumber: string | null; sheetDepartureTime: string | null; sheetArrivalTime: string | null;
  apiFlightNumber: string | null; apiDepartureTime: string | null; apiArrivalTime: string | null; apiArrivalDayOffset: number | null };

/** "IX 7900" per line (also "IX: 7,900" or "IX ₹7900") → { IX: 7900 }, or what's wrong. */
function parseInfantTable(text: string): Record<string, number> | string {
  const out: Record<string, number> = {};
  for (const [n, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.toUpperCase().match(/^([A-Z0-9]{2})\s*[:=\-]?\s*₹?\s*([\d,]+)$/);
    if (!m) return `Infant fare per airline, line ${n + 1}: write it like "IX 7900".`;
    out[m[1]] = Number(m[2].replace(/,/g, ""));
  }
  return out;
}

const card: React.CSSProperties = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: 14, marginBottom: 16, color: "#cbd5e1", fontSize: 13 };
const btn: React.CSSProperties = { background: "#0D4B96", color: "white", border: "none", borderRadius: 8, padding: "8px 14px", fontWeight: 700, fontSize: 13, cursor: "pointer" };
const ghost: React.CSSProperties = { ...btn, background: "transparent", border: "1px solid #334155", color: "#cbd5e1" };
const input: React.CSSProperties = { padding: "7px 10px", borderRadius: 8, border: "1px solid #334155", background: "#020617", color: "#e2e8f0", fontSize: 13 };
const th: React.CSSProperties = { textAlign: "left", padding: "6px 8px", color: "#64748b", fontSize: 11, textTransform: "uppercase", borderBottom: "1px solid #1e293b" };
const td: React.CSSProperties = { padding: "7px 8px", borderBottom: "1px solid #1e293b", verticalAlign: "top" };
const fmtFn = (v: string | null) => (v ? v.replace(/^([A-Z0-9]{2})(\d)/, "$1 $2") : "—");
const diff = (a: string | null, b: string | null) => (a ?? "") !== (b ?? "");

export function GroupSheetPanel({ onImported }: { onImported: () => void }) {
  const [data, setData] = useState<{ settings: Settings; serviceAccountEmail: string | null; flightApiConfigured: boolean; checks: Check[]; sheetButton?: { createdAt: string } | null } | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [infantText, setInfantText] = useState("");

  const load = useCallback(async () => {
    const r = await fetch(`${API}/api/admin/flight-sources/group-sheet`, { headers: apiHeaders() });
    if (!r.ok) return;
    const d = await r.json();
    setData(d); setForm(d.settings);
    setInfantText(Object.entries(d.settings.infantFareByAirline ?? {}).map(([k, v]) => `${k} ${v}`).join("\n"));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function call(path: string, method: string, body?: unknown, label = path) {
    setBusy(label); setMsg(null);
    try {
      const r = await fetch(`${API}/api/admin/flight-sources/group-sheet${path}`, { method, headers: apiHeaders(), ...(body ? { body: JSON.stringify(body) } : {}) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok && !("imported" in d)) throw new Error(d.error ?? d.message ?? `HTTP ${r.status}`);
      return d;
    } catch (e: any) { setMsg({ ok: false, text: e.message }); return null; } finally { setBusy(""); }
  }

  if (!data || !form) return null;
  // Same flight with exactly the same difference on several dates: decided together.
  const groupKey = (c: Check) => [c.airline, c.origin, c.destination, c.sheetFlightNumber, c.sheetDepartureTime, c.sheetArrivalTime, c.apiFlightNumber, c.apiDepartureTime, c.apiArrivalTime].join("|");
  const groups = new Map<string, number>();
  for (const c of data.checks) groups.set(groupKey(c), (groups.get(groupKey(c)) ?? 0) + 1);
  const sameCount = (c: Check) => groups.get(groupKey(c)) ?? 1;
  const s = data.settings, last = s.lastSync;
  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <b style={{ color: "#f1f5f9", fontSize: 14 }}>Group fares sheet: {s.enabled ? <span style={{ color: "#86efac" }}>On</span> : <span style={{ color: "#fca5a5" }}>Off</span>}</b>
          {data.checks.length > 0 && <span style={{ marginLeft: 10, background: "#7c2d12", color: "#fed7aa", borderRadius: 999, padding: "2px 9px", fontSize: 12, fontWeight: 700 }}>{data.checks.length} flight check{data.checks.length > 1 ? "s" : ""} to review</span>}
          <div style={{ color: "#94a3b8", marginTop: 4 }}>
            {last ? <>Last sync {new Date(last.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}: {last.ok
              ? `${last.imported} group fares, ${last.filled} values filled in red, ${last.mismatches} to check, ${last.skipped} rows not on the website${last.deactivated ? `, ${last.deactivated} removed` : ""}${last.relinked ? `, ${last.relinked} Zamra IDs re-matched to their rows` : ""}${last.published ? `, ${last.published} published by the sheet` : ""}${last.unpublished ? `, ${last.unpublished} unpublished by the sheet` : ""}`
              : <span style={{ color: "#fca5a5" }}>{last.errors[0]}</span>}</> : "Not synced yet."}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={ghost} onClick={() => setOpen(!open)}>{open ? "Hide settings" : "Settings"}</button>
          <button style={btn} disabled={!!busy || !s.sheetUrl} onClick={async () => {
            const d = await call("/sync", "POST", undefined, "sync");
            if (d) { setMsg({ ok: !!d.ok, text: d.ok ? `Synced: ${d.imported} group fares, ${d.filled} values filled, ${d.mismatches} to check.` : d.errors?.[0] ?? "Sync failed" }); await load(); onImported(); }
          }}>{busy === "sync" ? "Syncing…" : "Sync sheet now"}</button>
        </div>
      </div>

      {msg && <div style={{ marginTop: 10, color: msg.ok ? "#86efac" : "#fca5a5" }}>{msg.text}</div>}

      {open && (
        <form style={{ marginTop: 12, display: "grid", gap: 10, borderTop: "1px solid #1e293b", paddingTop: 12 }} onSubmit={async (e) => {
          e.preventDefault();
          const byAirline = parseInfantTable(infantText);
          if (typeof byAirline === "string") { setMsg({ ok: false, text: byAirline }); return; }
          const d = await call("", "PUT", { infantFareByAirline: byAirline, enabled: form.enabled, sheetUrl: form.sheetUrl, autoPublish: form.autoPublish, flightCheck: form.flightCheck, defaultSeats: Number(form.defaultSeats) || 0,
            infantFareMode: form.infantFareMode ?? "free", infantFareValue: Number(form.infantFareValue) || 0 }, "save");
          if (d) { setMsg({ ok: true, text: "Saved." }); await load(); }
        }}>
          <label style={{ display: "grid", gap: 4 }}>Google Sheets link of the group fares tab
            <input style={input} value={form.sheetUrl} onChange={(e) => setForm({ ...form, sheetUrl: e.target.value })} placeholder="https://docs.google.com/spreadsheets/d/…/edit?gid=…" />
          </label>
          <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
            <label><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Read the sheet every 15 minutes</label>
            <label><input type="checkbox" checked={form.flightCheck} onChange={(e) => setForm({ ...form, flightCheck: e.target.checked })} /> Check flight numbers and times with the airline schedule</label>
            <label><input type="checkbox" checked={form.autoPublish} onChange={(e) => setForm({ ...form, autoPublish: e.target.checked })} /> Publish new rows on the website straight away</label>
            <label>Seats when “Available Seats” is empty <input style={{ ...input, width: 70 }} type="number" min={0} max={999} value={form.defaultSeats} onChange={(e) => setForm({ ...form, defaultSeats: Number(e.target.value) })} /></label>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            Infant fare (when the sheet has no “Infant Fare” column):
            <select style={input} value={form.infantFareMode ?? "free"} onChange={(e) => setForm({ ...form, infantFareMode: e.target.value as Settings["infantFareMode"] })}>
              <option value="free">Free</option><option value="fixed">Fixed amount</option><option value="percent">% of the adult fare</option>
            </select>
            {form.infantFareMode && form.infantFareMode !== "free" && (
              <input style={{ ...input, width: 110 }} type="number" min={0} max={form.infantFareMode === "percent" ? 100 : 1000000} value={form.infantFareValue ?? 0}
                onChange={(e) => setForm({ ...form, infantFareValue: Number(e.target.value) })} placeholder={form.infantFareMode === "percent" ? "e.g. 10" : "e.g. 5000"} />
            )}
            <span style={{ color: "#94a3b8" }}>{form.infantFareMode === "percent" ? "% (rounded)" : form.infantFareMode === "fixed" ? "in the fare's currency" : ""} · applied on the next sync. A “Child Fare” column in the sheet is used too, if added.</span>
          </div>
          <label style={{ display: "grid", gap: 4 }}>
            <span>Infant fare per airline (₹, fixed): one airline per line, e.g. <code>IX 7900</code>. Used for that airline&apos;s ₹ fares instead of the setting above or a sheet value; other airlines use the setting above.</span>
            <textarea style={{ ...input, minHeight: 110, fontFamily: "monospace" }} value={infantText} onChange={(e) => setInfantText(e.target.value)} placeholder={"IX 7900\n6E 6300\nSV 3900"} />
          </label>
          <div style={{ color: "#94a3b8", lineHeight: 1.6 }}>
            Google service account: {data.serviceAccountEmail
              ? <>share the sheet with <b style={{ color: "#e2e8f0" }}>{data.serviceAccountEmail}</b> as <b>Editor</b>.</>
              : <span style={{ color: "#fca5a5" }}>not set up (GOOGLE_SERVICE_ACCOUNT_JSON in Cloudflare).</span>}
            <br />Airline schedule API: {data.flightApiConfigured ? <span style={{ color: "#86efac" }}>connected</span> : <span style={{ color: "#fca5a5" }}>not set up (AERODATABOX_API_KEY in Cloudflare)</span>}.
            <br />Zamra adds a “Zamra ID” column at the end of the sheet: don&apos;t edit or delete it. A “Publish” column (Yes / No) decides what is on the website on each sync and overrules Publish selected here; rows with it empty are published from Admin. An “Infant Fare” value in a row is used before the airline&apos;s fixed infant price. Values Zamra fills are in <span style={{ color: "#f87171" }}>red</span>; typed values are never changed without your Accept.
            Price, flight, times, seats, baggage and the booking deadline come from the sheet; Published, title, description and traveller limits are set here.
          </div>
          <div><button style={btn} disabled={!!busy}>{busy === "save" ? "Saving…" : "Save"}</button></div>
          {last && last.errors.length > 0 && (
            <details><summary style={{ cursor: "pointer" }}>Rows not on the website / problems ({last.errors.length})</summary>
              <ul style={{ margin: "6px 0 0 16px", color: "#fca5a5" }}>{last.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            </details>
          )}
        </form>
      )}
      {open && <SheetButtonSetup info={data.sheetButton ?? null} call={call} onChange={load} />}

      {data.checks.length > 0 && (
        <div style={{ marginTop: 12, borderTop: "1px solid #1e293b", paddingTop: 12 }}>
          <b style={{ color: "#f1f5f9" }}>Flight checks</b>
          <span style={{ color: "#94a3b8" }}> — typed flight numbers / times that differ from the airline schedule. <b>Accept</b> writes the schedule into the sheet in red; <b>Keep mine</b> leaves the sheet as it is.</span>
          <div style={{ overflowX: "auto", marginTop: 8 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>{["Row", "Flight", "Date", "In the sheet", "Airline schedule", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {data.checks.map((c) => { const n = sameCount(c); return (
                  <tr key={c.id}>
                    <td style={td}>{c.sheetRow ?? "—"}</td>
                    <td style={td}>{c.airline} {c.origin} → {c.destination}</td>
                    <td style={td}>{c.travelDate}</td>
                    <td style={td}>{fmtFn(c.sheetFlightNumber)} · {c.sheetDepartureTime ?? "—"} → {c.sheetArrivalTime ?? "—"}</td>
                    <td style={td}>
                      <span style={{ color: diff(c.sheetFlightNumber, c.apiFlightNumber) ? "#f87171" : undefined }}>{fmtFn(c.apiFlightNumber)}</span> ·{" "}
                      <span style={{ color: diff(c.sheetDepartureTime, c.apiDepartureTime) ? "#f87171" : undefined }}>{c.apiDepartureTime ?? "—"}</span> →{" "}
                      <span style={{ color: diff(c.sheetArrivalTime, c.apiArrivalTime) ? "#f87171" : undefined }}>{c.apiArrivalTime ?? "—"}{c.apiArrivalDayOffset ? ` (+${c.apiArrivalDayOffset})` : ""}</span>
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <button style={{ ...btn, padding: "5px 10px" }} disabled={!!busy} onClick={async () => { if (await call(`/checks/${c.id}`, "POST", { decision: "accept" }, c.id)) { await load(); onImported(); } }}>Accept</button>{" "}
                      <button style={{ ...ghost, padding: "5px 10px" }} disabled={!!busy} onClick={async () => { if (await call(`/checks/${c.id}`, "POST", { decision: "keep" }, c.id)) await load(); }}>Keep mine</button>
                      {n > 1 && <div style={{ marginTop: 4, fontSize: 12 }}>
                        <span style={{ color: "#94a3b8" }}>All {n} dates: </span>
                        <button style={{ ...btn, padding: "2px 8px", fontSize: 12 }} disabled={!!busy} onClick={async () => {
                          if (!confirm(`Accept the airline schedule for all ${n} dates of ${fmtFn(c.sheetFlightNumber)} ${c.origin} → ${c.destination}? The sheet is updated in red.`)) return;
                          const d = await call(`/checks/${c.id}`, "POST", { decision: "accept", sameFlight: true }, c.id);
                          if (d) { setMsg({ ok: true, text: `Accepted ${d.decided} date(s)${d.skipped?.length ? `; ${d.skipped.length} skipped (row changed): sync and check again` : ""}.` }); await load(); onImported(); }
                        }}>Accept all</button>{" "}
                        <button style={{ ...ghost, padding: "2px 8px", fontSize: 12 }} disabled={!!busy} onClick={async () => {
                          if (!confirm(`Keep the sheet's values for all ${n} dates of ${fmtFn(c.sheetFlightNumber)} ${c.origin} → ${c.destination}?`)) return;
                          const d = await call(`/checks/${c.id}`, "POST", { decision: "keep", sameFlight: true }, c.id);
                          if (d) { setMsg({ ok: true, text: `Kept the sheet's values for ${d.decided} date(s).` }); await load(); }
                        }}>Keep mine for all</button>
                      </div>}
                    </td>
                  </tr>
                ); })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// The "ZamraBooking → Update website now" menu inside the Google Sheet (Apps Script). The key is shown only
// here, once, inside the script; making a new one stops the old script.
export function sheetButtonScript(apiUrl: string, key: string): string {
  return `// ZamraBooking: adds the menu "ZamraBooking → Update website now" to this Google Sheet.
// Paste in Extensions → Apps Script, Save, then reload the sheet. Keep this key private.
const ZAMRA_URL = ${JSON.stringify(`${apiUrl.replace(/\/$/, "")}/api/group-fares/sheet-sync`)};
const ZAMRA_KEY = ${JSON.stringify(key)};

function onOpen() {
  SpreadsheetApp.getUi().createMenu("ZamraBooking").addItem("Update website now", "zamraUpdateWebsite").addToUi();
}

function zamraUpdateWebsite() {
  const ss = SpreadsheetApp.getActive();
  SpreadsheetApp.flush();   // save the latest edits first
  ss.toast("Updating the website…", "ZamraBooking", 60);
  let message;
  try {
    const res = UrlFetchApp.fetch(ZAMRA_URL, {
      method: "post", contentType: "application/json", muteHttpExceptions: true,
      headers: { "x-tenant-slug": "zamra" },
      payload: JSON.stringify({ key: ZAMRA_KEY }),
    });
    const data = JSON.parse(res.getContentText() || "{}");
    message = data.message || ("Website not updated (error " + res.getResponseCode() + ").");
  } catch (e) {
    message = "Website not updated: " + e;
  }
  ss.toast(message, "ZamraBooking", 20);
}
`;
}

function SheetButtonSetup({ info, call, onChange }: {
  info: { createdAt: string } | null;
  call: (path: string, method: string, body?: unknown, label?: string) => Promise<any>;
  onChange: () => Promise<void>;
}) {
  const [script, setScript] = useState("");
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ marginTop: 12, borderTop: "1px solid #1e293b", paddingTop: 12, display: "grid", gap: 8 }}>
      <b style={{ color: "#f1f5f9" }}>“Update website now” button in the Google Sheet</b>
      <span style={{ color: "#94a3b8", lineHeight: 1.6 }}>
        Adds a <b>ZamraBooking → Update website now</b> menu to the sheet: one click reads the sheet straight away (like Sync sheet now) and shows the result in the sheet.
        {info ? <> A button key was made on {new Date(info.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}. Making a new script stops the old one.</> : " No button set up yet."}
      </span>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" style={btn} onClick={async () => {
          if (info && !confirm("Make a new script? The script already in the sheet will stop working until it is replaced.")) return;
          const d = await call("/button", "POST", {}, "button");
          if (d?.key) { setScript(sheetButtonScript(API, d.key)); setCopied(false); await onChange(); }
        }}>{info ? "Make a new script" : "Make the script"}</button>
        {info && <button type="button" style={ghost} onClick={async () => {
          if (!confirm("Switch the sheet's button off? Its script stops working.")) return;
          const d = await call("/button", "DELETE", undefined, "button-off");
          if (d) { setScript(""); await onChange(); }
        }}>Switch the button off</button>}
      </div>
      {script && (
        <div style={{ display: "grid", gap: 6 }}>
          <ol style={{ margin: "0 0 0 18px", lineHeight: 1.7 }}>
            <li>Open the group fares Google Sheet → <b>Extensions → Apps Script</b>.</li>
            <li>Delete what is there, paste the script below, click <b>Save</b>.</li>
            <li>Reload the sheet. Click <b>ZamraBooking → Update website now</b>; the first time Google asks for permission: <b>Allow</b>.</li>
          </ol>
          <span style={{ color: "#fbbf24" }}>This key is shown only now. Don&apos;t share the script outside your team.</span>
          <textarea readOnly style={{ ...input, minHeight: 220, fontFamily: "monospace", fontSize: 12 }} value={script} onFocus={(e) => e.currentTarget.select()} />
          <div><button type="button" style={ghost} onClick={async () => { await navigator.clipboard.writeText(script).catch(() => {}); setCopied(true); }}>{copied ? "Copied ✓" : "Copy script"}</button></div>
        </div>
      )}
    </div>
  );
}
