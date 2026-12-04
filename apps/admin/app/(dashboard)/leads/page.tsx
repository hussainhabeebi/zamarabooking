"use client";
// Admin → Leads: customers to call back, Hot leads first, then by follow-up date (docs/crm.md).
// Leads are made automatically by the hourly rules (repeated searches, searched but not booked) or by hand.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { adminApi } from "../../../lib/files";
import { money, ui } from "../../../lib/ui";
import { Badge, LEAD_STATUSES, when } from "./lead-ui";

type Lead = {
  id: string; customerId: string | null; name: string | null; phone: string | null; status: string; statusLabel: string;
  origin: string | null; destination: string | null; departureDate: string | null; searches: number; lastSearchAt: string | null;
  lowestFare: number | null; currency: string | null; assignedTo: { id: string; name: string } | null; followUpAt: string | null; source: string;
};
type Rules = { enabled: boolean; hotSearches: number; hotDays: number; followUpHours: number; autoAssign: boolean; updatedAt?: string };
type Me = { fullAccess: boolean };

export default function LeadsPage() {
  const [status, setStatus] = useState("OPEN");
  const [assigned, setAssigned] = useState("");
  const [due, setDue] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ leads: Lead[]; total: number; pageSize: number } | null>(null);
  const [staff, setStaff] = useState<{ id: string; name: string; open: number }[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [view, setView] = useState<"list" | "report" | "rules">("list");

  useEffect(() => {
    const s = new URLSearchParams(window.location.search);
    if (s.get("status")) setStatus(s.get("status")!);
    if (s.get("assigned")) setAssigned(s.get("assigned")!);
    if (s.get("due") === "1") setDue(true);
    adminApi("/api/admin/leads/staff").then((r) => setStaff(r.staff)).catch(() => {});
    adminApi("/api/admin/me").then(setMe).catch(() => {});
  }, []);

  const load = useCallback((query = q) => {
    const s = new URLSearchParams({ page: String(page) });
    if (status) s.set("status", status);
    if (assigned) s.set("assigned", assigned);
    if (due) s.set("due", "1");
    if (query.trim()) s.set("q", query.trim());
    adminApi(`/api/admin/leads?${s}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [status, assigned, due, page, q]);
  useEffect(() => { load(); }, [status, assigned, due, page]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const overdue = (l: Lead) => l.followUpAt && Date.parse(l.followUpAt) < Date.now();

  return (
    <div style={{ maxWidth: 1250 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <h1 style={ui.h1}>Leads</h1>
          <p style={ui.sub}>Customers who searched but haven&apos;t booked. Hot leads and due follow-ups are at the top.</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={ui.chip(view === "list")} onClick={() => setView("list")}>Leads</button>
          <button style={ui.chip(view === "report")} onClick={() => setView("report")}>Staff report</button>
          {me?.fullAccess && <button style={ui.chip(view === "rules")} onClick={() => setView("rules")}>Automation rules</button>}
          <button style={ui.btn} onClick={() => setShowAdd((v) => !v)}>➕ Add lead</button>
        </div>
      </div>
      {showAdd && <AddLead onDone={(id) => { setShowAdd(false); window.location.href = `/leads/${id}`; }} />}
      {error && <p style={ui.err}>{error}</p>}

      {view === "report" && <Report />}
      {view === "rules" && <RulesCard />}
      {view === "list" && (
        <>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            {[["OPEN", "All open"], ...LEAD_STATUSES, ["", "Everything"]].map(([k, l]) => (
              <button key={k || "all"} style={ui.chip(status === k)} onClick={() => { setStatus(k); setPage(1); }}>{l}</button>
            ))}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            <select style={ui.input} value={assigned} onChange={(e) => { setAssigned(e.target.value); setPage(1); }}>
              <option value="">Anyone</option><option value="me">Mine</option><option value="none">Not assigned</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.open} open)</option>)}
            </select>
            <label style={{ ...ui.text, display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={due} onChange={(e) => { setDue(e.target.checked); setPage(1); }} /> Follow-up due today</label>
            <input style={{ ...ui.input, flex: "1 1 220px" }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="ZB number, name, mobile or route (CCJ-DXB)" />
            <button style={ui.btn}>Search</button>
          </form>
          {data && (
            <div style={ui.card}>
              <p style={{ ...ui.muted, marginBottom: 8 }}>{data.total} lead{data.total === 1 ? "" : "s"}</p>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead><tr>{["Customer", "Mobile", "Status", "Route", "Travel", "Searches", "Fare seen", "Last search", "Follow-up", "Staff"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
                  <tbody>
                    {data.leads.map((l) => (
                      <tr key={l.id} style={{ cursor: "pointer" }} onClick={() => { window.location.href = `/leads/${l.id}`; }}>
                        <td style={ui.td}><Link href={`/leads/${l.id}`} style={{ color: "#93c5fd", fontWeight: 700 }}>{l.name ?? "—"}</Link><div style={ui.muted}>{l.customerId ?? (l.source === "MANUAL" ? "added by hand" : "")}</div></td>
                        <td style={ui.td}>{l.phone ?? "—"}</td>
                        <td style={ui.td}><Badge status={l.status} label={l.statusLabel} /></td>
                        <td style={ui.td}>{l.origin ? `${l.origin} → ${l.destination}` : "—"}</td>
                        <td style={ui.td}>{l.departureDate ?? "—"}</td>
                        <td style={ui.td}>{l.searches || "—"}</td>
                        <td style={ui.td}>{l.lowestFare === null ? "—" : money(l.lowestFare, l.currency ?? "INR")}</td>
                        <td style={ui.td}>{when(l.lastSearchAt)}</td>
                        <td style={{ ...ui.td, color: overdue(l) ? "#f87171" : ui.td.color, fontWeight: overdue(l) ? 700 : 400 }}>{when(l.followUpAt)}</td>
                        <td style={ui.td}>{l.assignedTo?.name ?? <span style={ui.muted}>—</span>}</td>
                      </tr>
                    ))}
                    {!data.leads.length && <tr><td style={ui.td} colSpan={10}>No leads here.</td></tr>}
                  </tbody>
                </table>
              </div>
              {pages > 1 && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
                  <button style={ui.ghost} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Previous</button>
                  <span style={ui.muted}>Page {page} of {pages}</span>
                  <button style={ui.ghost} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next →</button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AddLead({ onDone }: { onDone: (id: string) => void }) {
  const [f, setF] = useState({ customer: "", name: "", phone: "", email: "", origin: "", destination: "", departureDate: "", note: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const body = Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim()));
    try { const r = await adminApi<{ lead: { id: string } }>("/api/admin/leads", { method: "POST", body: JSON.stringify(body) }); onDone(r.lead.id); }
    catch (err: any) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={save} style={ui.card}>
      <h2 style={ui.h2}>Add a lead</h2>
      <p style={{ ...ui.muted, marginBottom: 10 }}>For a registered customer enter their ZB number. For a walk-in or phone enquiry enter the name and mobile number.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 10 }}>
        <label style={ui.label}>Customer ID<input style={ui.input} value={f.customer} onChange={set("customer")} placeholder="ZB10001" /></label>
        <label style={ui.label}>Name<input style={ui.input} value={f.name} onChange={set("name")} /></label>
        <label style={ui.label}>Mobile<input style={ui.input} value={f.phone} onChange={set("phone")} placeholder="+91 98…" /></label>
        <label style={ui.label}>Email<input style={ui.input} value={f.email} onChange={set("email")} /></label>
        <label style={ui.label}>From<input style={ui.input} value={f.origin} onChange={set("origin")} placeholder="CCJ" maxLength={3} /></label>
        <label style={ui.label}>To<input style={ui.input} value={f.destination} onChange={set("destination")} placeholder="DXB" maxLength={3} /></label>
        <label style={ui.label}>Travel date<input style={ui.input} type="date" value={f.departureDate} onChange={set("departureDate")} /></label>
      </div>
      <label style={{ ...ui.label, marginTop: 10 }}>Note<textarea style={{ ...ui.input, minHeight: 60 }} value={f.note} onChange={set("note")} /></label>
      {error && <p style={ui.err}>{error}</p>}
      <button style={{ ...ui.btn, marginTop: 10 }} disabled={busy}>{busy ? "Saving…" : "Save lead"}</button>
    </form>
  );
}

function Report() {
  const [r, setR] = useState<any>(null);
  useEffect(() => { adminApi("/api/admin/leads/report").then(setR).catch(() => {}); }, []);
  if (!r) return <p style={ui.muted}>Loading…</p>;
  return (
    <div style={ui.card}>
      <h2 style={ui.h2}>Last 30 days: {r.total} leads, {r.booked} booked ({r.conversion}%)</h2>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        {r.byStatus.filter((s: any) => s.leads).map((s: any) => <span key={s.status} style={ui.text}><Badge status={s.status} label={`${s.label}: ${s.leads}`} /></span>)}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["Staff", "Leads", "Open", "Booked", "Lost / not interested", "Calls, messages & notes", "Conversion"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>
            {r.byStaff.map((s: any) => <tr key={s.staffId ?? "none"}>{[s.staff, s.leads, s.open, s.booked, s.lost, s.contacts, `${s.conversion}%`].map((v, i) => <td key={i} style={ui.td}>{v}</td>)}</tr>)}
            {!r.byStaff.length && <tr><td style={ui.td} colSpan={7}>No leads in the last 30 days.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RulesCard() {
  const [r, setR] = useState<Rules | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { adminApi("/api/admin/leads/rules").then((d) => setR(d.rules)).catch((e) => setError(e.message)); }, []);
  if (!r) return error ? <p style={ui.err}>{error}</p> : <p style={ui.muted}>Loading…</p>;
  const save = async () => {
    setMsg(""); setError("");
    try { const d = await adminApi("/api/admin/leads/rules", { method: "PUT", body: JSON.stringify(r) }); setR(d.rules); setMsg("Saved. The rules run every hour."); }
    catch (e: any) { setError(e.message); }
  };
  const runNow = async () => {
    setMsg(""); setError("");
    try { const d = await adminApi("/api/admin/leads/rules/run", { method: "POST" }); const x = d.result;
      setMsg(`Done: ${x.created} new, ${x.hot} hot, ${x.reopened} reopened, ${x.booked} booked, ${x.assigned} assigned.`); }
    catch (e: any) { setError(e.message); }
  };
  const n = (k: keyof Rules) => (e: React.ChangeEvent<HTMLInputElement>) => setR({ ...r, [k]: Number(e.target.value) });
  return (
    <div style={ui.card}>
      <h2 style={ui.h2}>Automation rules</h2>
      <label style={{ ...ui.text, display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} /> Run the rules every hour
      </label>
      <div style={{ display: "grid", gap: 12, ...ui.text }}>
        <div><b>Rule A — Hot lead:</b> the same route and date searched <input style={{ ...ui.input, width: 64 }} type="number" min={2} max={50} value={r.hotSearches} onChange={n("hotSearches")} /> times
          within <input style={{ ...ui.input, width: 64 }} type="number" min={1} max={60} value={r.hotDays} onChange={n("hotDays")} /> days, without a paid booking.</div>
        <div><b>Rule B — Follow-up:</b> searched with results and no paid booking after <input style={{ ...ui.input, width: 72 }} type="number" min={1} max={720} value={r.followUpHours} onChange={n("followUpHours")} /> hours → New lead with a follow-up due.</div>
        <div><b>Rule C — Fare drop:</b> fare alerts customers set up on the website (WhatsApp, email, push). Unchanged; see Analytics → Fare alerts.</div>
        <div><b>Rule D — Booked:</b> when the customer pays for a booking, the lead becomes Booked and follow-ups stop. Always on.</div>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={r.autoAssign} onChange={(e) => setR({ ...r, autoAssign: e.target.checked })} />
          <span><b>Rule E — Assign:</b> give each new lead to the staff member (with “Customers &amp; leads”) who has the fewest open leads.</span></label>
      </div>
      <p style={{ ...ui.muted, marginTop: 10 }}>Only signed-in customers&apos; searches are used, and only while search tracking is on. The rules never send messages to customers.</p>
      {msg && <p style={ui.ok}>{msg}</p>}{error && <p style={ui.err}>{error}</p>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button style={ui.btn} onClick={() => void save()}>Save rules</button>
        <button style={ui.ghost} onClick={() => void runNow()}>Run now</button>
      </div>
    </div>
  );
}
