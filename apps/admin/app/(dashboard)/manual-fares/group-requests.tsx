"use client";
// Admin → Manual fares → Group requests (docs/group-requests.md): customers who opened BOOK GROUP FARE on a
// sheet group fare. Saved when they open it ("Opened"), SUBMITTED when they click REQUEST FOR BOOKING.
// Staff change the status, contact the customer (WhatsApp / call) and keep follow-up notes here.
import { useCallback, useEffect, useState } from "react";
import { API, apiHeaders } from "@/lib/api";

type Req = {
  id: string; requestNo: string; customerId: string | null; customerNo: string | null; name: string | null; phone: string | null; email: string | null;
  origin: string; destination: string; travelDate: string; airline: string | null; airlineName: string | null; flightNumber: string | null;
  departureTime: string | null; arrivalTime: string | null; arrivalDayOffset: number; checkedBaggage: string | null; cabinBaggage: string | null;
  adults: number; children: number; infants: number; fareTotal: number | null; currency: string;
  status: string; submittedAt: string | null; alertSentAt: string | null; followUpAt: string | null; createdAt: string; notes: number;
};
type Note = { id: string; kind: string; text: string | null; fromStatus: string | null; toStatus: string | null; createdAt: string; staff: string | null };
type Status = { key: string; label: string };

const COLORS: Record<string, string> = { NEW: "#64748b", SUBMITTED: "#f59e0b", CONTACTED: "#3b82f6", FOLLOW_UP: "#a855f7", CONFIRMED: "#22c55e", TICKETED: "#16a34a", NOT_INTERESTED: "#94a3b8", CANCELLED: "#ef4444" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");
const dayText = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const money = (n: number | null, cur: string) => (n === null ? "—" : `${cur === "INR" ? "₹" : `${cur} `}${Math.round(n).toLocaleString("en-IN")}`);
const pax = (r: Req) => [`${r.adults} adult${r.adults === 1 ? "" : "s"}`, r.children ? `${r.children} child${r.children === 1 ? "" : "ren"}` : "", r.infants ? `${r.infants} infant${r.infants === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
const waDigits = (p: string | null) => (p ?? "").replace(/\D/g, "");
const waText = (r: Req) => `Hello ${r.name ?? ""}, this is Zamra Travels about your group fare request ${r.requestNo}: ${r.origin} → ${r.destination} on ${dayText(r.travelDate)}, ${[r.airlineName, r.flightNumber].filter(Boolean).join(" ")} ${r.departureTime ?? ""}, ${pax(r)}, ${money(r.fareTotal, r.currency)}.`;

export function GroupRequests({ onCount }: { onCount?: (n: number) => void }) {
  const [filters, setFilters] = useState({ status: "OPEN", q: "", from: "", to: "", page: 1 });
  const [data, setData] = useState<{ requests: Req[]; total: number; page: number; pageSize: number; counts: Record<string, number>; statuses: Status[] } | null>(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError("");
    const p = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== "" && v !== null).map(([k, v]) => [k, String(v)]));
    try {
      const r = await fetch(`${API}/api/admin/flight-sources/group-requests?${p}`, { headers: apiHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setData(d);
      onCount?.(d.counts?.SUBMITTED ?? 0);
    } catch (e: any) { setError(e.message); }
  }, [filters, onCount]);
  useEffect(() => { load(); }, [load]);

  const statuses = data?.statuses ?? [];
  const label = (k: string) => statuses.find((s) => s.key === k)?.label ?? k;
  const set = (k: string, v: string) => setFilters((f) => ({ ...f, [k]: v, page: 1 }));

  return (
    <div>
      <p style={{ color: "#94a3b8", fontSize: 13, margin: "0 0 12px", lineHeight: 1.5, maxWidth: 820 }}>
        Group fares from the Google Sheet are booked on request: no online payment. A request is saved as soon as a customer opens <b>BOOK GROUP FARE</b>
        (<i>Opened</i>) and becomes <b>Submitted</b> when they click <b>REQUEST FOR BOOKING</b>. You then get a WhatsApp alert on the numbers set in
        Fares → “WhatsApp alerts for group bookings”. Contact the customer, collect the payment directly, and keep the status and notes up to date here.
      </p>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {[{ key: "OPEN", label: "To handle" }, ...statuses, { key: "ALL", label: "All" }].map((s) => (
          <button key={s.key} onClick={() => set("status", s.key)} style={{ ...chip, ...(filters.status === s.key ? chipOn : {}) }}>
            {s.label}{data?.counts && s.key in data.counts ? ` (${data.counts[s.key]})` : s.key === "OPEN" && data ? ` (${(data.counts.SUBMITTED ?? 0) + (data.counts.CONTACTED ?? 0) + (data.counts.FOLLOW_UP ?? 0)})` : ""}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input style={{ ...input, flex: "1 1 260px" }} placeholder="Search name, WhatsApp, GR / ZB number, route, flight" value={filters.q} onChange={(e) => set("q", e.target.value)} />
        <label style={lbl}>Requested from<input type="date" style={input} value={filters.from} onChange={(e) => set("from", e.target.value)} /></label>
        <label style={lbl}>to<input type="date" style={input} value={filters.to} onChange={(e) => set("to", e.target.value)} /></label>
      </div>
      {error && <div style={errBox}>{error}</div>}
      <div style={{ overflowX: "auto", background: "#1e293b", border: "1px solid #334155", borderRadius: 12 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead><tr>{["Request", "Customer", "Flight", "Travellers / fare", "Status", "Follow-up", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
          <tbody>
            {data?.requests.map((r) => (
              <tr key={r.id}>
                <td style={td}><b>{r.requestNo}</b><small style={sub}>{when(r.submittedAt ?? r.createdAt)}</small></td>
                <td style={td}>{r.name ?? <i style={{ color: "#64748b" }}>Not given yet</i>}<small style={sub}>{r.phone ?? "—"}{r.customerNo ? ` · ${r.customerNo}` : ""}</small></td>
                <td style={td}><b>{r.origin} → {r.destination}</b> · {dayText(r.travelDate)}<small style={sub}>{[r.airlineName, r.flightNumber].filter(Boolean).join(" ")} · {r.departureTime ?? "—"} → {r.arrivalTime ?? "—"}{r.arrivalDayOffset ? ` (+${r.arrivalDayOffset})` : ""}</small></td>
                <td style={td}>{pax(r)}<small style={sub}>{money(r.fareTotal, r.currency)}</small></td>
                <td style={td}><span style={{ ...badge, background: COLORS[r.status] ?? "#64748b" }}>{label(r.status)}</span>{r.notes ? <small style={sub}>{r.notes} note{r.notes === 1 ? "" : "s"}</small> : null}</td>
                <td style={td}>{r.followUpAt ? dayText(r.followUpAt) : "—"}</td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>
                  {waDigits(r.phone) && <a href={`https://wa.me/${waDigits(r.phone)}?text=${encodeURIComponent(waText(r))}`} target="_blank" rel="noopener noreferrer" style={{ ...small, textDecoration: "none", marginRight: 6 }}>WhatsApp</a>}
                  <button style={small} onClick={() => setOpenId(r.id)}>Open</button>
                </td>
              </tr>
            ))}
            {data && !data.requests.length && <tr><td style={{ ...td, color: "#64748b" }} colSpan={7}>No requests here.</td></tr>}
          </tbody>
        </table>
      </div>
      {data && data.total > data.pageSize && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, color: "#94a3b8", fontSize: 13 }}>
          <button style={small} disabled={data.page <= 1} onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}>‹ Previous</button>
          Page {data.page} of {Math.ceil(data.total / data.pageSize)}
          <button style={small} disabled={data.page * data.pageSize >= data.total} onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}>Next ›</button>
        </div>
      )}
      {openId && <RequestDetail id={openId} statuses={statuses} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}

function RequestDetail({ id, statuses, onClose, onChanged }: { id: string; statuses: Status[]; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<{ request: Req; notes: Note[] } | null>(null);
  const [status, setStatus] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [note, setNote] = useState("");
  const [kind, setKind] = useState("NOTE");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const fill = (x: { request: Req; notes: Note[] }) => { setD(x); setStatus(x.request.status); setFollowUp(x.request.followUpAt ?? ""); };
  useEffect(() => {
    fetch(`${API}/api/admin/flight-sources/group-requests/${id}`, { headers: apiHeaders() })
      .then(async (r) => { const x = await r.json(); if (!r.ok) throw new Error(x.error ?? `HTTP ${r.status}`); fill(x); })
      .catch((e) => setError(e.message));
  }, [id]);

  async function save() {
    if (!d) return;
    setBusy(true); setError("");
    try {
      const body: Record<string, unknown> = {};
      if (status !== d.request.status) body.status = status;
      if ((followUp || null) !== d.request.followUpAt) body.followUpAt = followUp || null;
      if (note.trim()) { body.note = note.trim(); body.kind = kind; }
      if (!Object.keys(body).length) { setBusy(false); return; }
      const r = await fetch(`${API}/api/admin/flight-sources/group-requests/${id}`, { method: "PATCH", headers: { ...apiHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const x = await r.json();
      if (!r.ok) throw new Error(x.error ?? `HTTP ${r.status}`);
      fill(x); setNote(""); onChanged();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  const r = d?.request;
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(2,6,23,.7)", zIndex: 50, display: "flex", justifyContent: "flex-end" }} onClick={onClose}>
      <div style={{ width: "min(560px, 100%)", height: "100%", overflowY: "auto", background: "#0f172a", borderLeft: "1px solid #334155", padding: 20, color: "#e2e8f0", fontSize: 13 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <b style={{ fontSize: 18 }}>{r ? `Group request ${r.requestNo}` : "Group request"}</b>
          <button style={small} onClick={onClose}>Close</button>
        </div>
        {error && <div style={errBox}>{error}</div>}
        {r && (
          <>
            <div style={box}>
              <Row l="Customer" v={r.name ?? "Not given yet"} />
              <Row l="WhatsApp" v={r.phone ?? "—"} />
              {r.email && <Row l="Email" v={r.email} />}
              <Row l="Customer ID" v={r.customerNo ?? (r.customerId ? "Account" : "Guest")} />
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                {waDigits(r.phone) && <a style={{ ...btnA, background: "#15803d" }} href={`https://wa.me/${waDigits(r.phone)}?text=${encodeURIComponent(waText(r))}`} target="_blank" rel="noopener noreferrer">WhatsApp customer</a>}
                {r.phone && <a style={btnA} href={`tel:${r.phone.replace(/[^\d+]/g, "")}`}>Call</a>}
                {r.email && <a style={btnA} href={`mailto:${r.email}?subject=${encodeURIComponent(`Your group fare request ${r.requestNo}`)}`}>Email</a>}
              </div>
            </div>
            <div style={box}>
              <Row l="Sector" v={`${r.origin} → ${r.destination}`} />
              <Row l="Travel date" v={dayText(r.travelDate)} />
              <Row l="Flight" v={[r.airlineName, r.flightNumber].filter(Boolean).join(" ") || "—"} />
              <Row l="Timing" v={`${r.departureTime ?? "—"} → ${r.arrivalTime ?? "—"}${r.arrivalDayOffset ? ` (+${r.arrivalDayOffset})` : ""}`} />
              <Row l="Baggage" v={[r.checkedBaggage && `${r.checkedBaggage} check-in`, r.cabinBaggage && `${r.cabinBaggage} cabin`].filter(Boolean).join(" + ") || "As per airline"} />
              <Row l="Travellers" v={pax(r)} />
              <Row l="Fare shown" v={money(r.fareTotal, r.currency)} />
              <Row l="Opened" v={when(r.createdAt)} />
              <Row l="Submitted" v={r.submittedAt ? `${when(r.submittedAt)}${r.alertSentAt ? " · WhatsApp alert sent" : " · no WhatsApp alert sent"}` : "Not yet"} />
            </div>
            <div style={box}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <label style={lbl}>Status<select style={input} value={status} onChange={(e) => setStatus(e.target.value)}>{statuses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
                <label style={lbl}>Follow up on<input type="date" style={input} value={followUp} onChange={(e) => setFollowUp(e.target.value)} /></label>
              </div>
              <label style={{ ...lbl, marginTop: 10 }}>Follow-up note
                <div style={{ display: "flex", gap: 8 }}>
                  <select style={{ ...input, width: 120 }} value={kind} onChange={(e) => setKind(e.target.value)}><option value="NOTE">Note</option><option value="CALL">Call</option><option value="WHATSAPP">WhatsApp</option></select>
                  <textarea style={{ ...input, flex: 1, minHeight: 70 }} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called, paying by UPI tomorrow" />
                </div>
              </label>
              <button style={{ ...btnA, marginTop: 10, border: "none", cursor: "pointer" }} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
            </div>
            <b style={{ display: "block", margin: "14px 0 6px" }}>History</b>
            {d!.notes.map((n) => (
              <div key={n.id} style={{ borderLeft: "2px solid #334155", padding: "4px 0 8px 10px", marginBottom: 4 }}>
                <small style={{ color: "#64748b" }}>{when(n.createdAt)} · {n.staff ?? (n.kind === "SYSTEM" ? "Website" : "Staff")} · {({ NOTE: "Note", CALL: "Call", WHATSAPP: "WhatsApp", STATUS: "Status", SYSTEM: "Website" } as Record<string, string>)[n.kind] ?? n.kind}</small>
                {n.toStatus && <div>Status: {statuses.find((s) => s.key === n.fromStatus)?.label ?? n.fromStatus} → <b>{statuses.find((s) => s.key === n.toStatus)?.label ?? n.toStatus}</b></div>}
                {n.text && <div style={{ whiteSpace: "pre-wrap" }}>{n.text}</div>}
              </div>
            ))}
            {!d!.notes.length && <p style={{ color: "#64748b" }}>No history yet.</p>}
          </>
        )}
      </div>
    </div>
  );
}

function Row({ l, v }: { l: string; v: string }) {
  return <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0" }}><span style={{ color: "#94a3b8" }}>{l}</span><b style={{ textAlign: "right" }}>{v}</b></div>;
}

const lbl: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 5, fontSize: 12, fontWeight: 600, color: "#94a3b8" };
const input: React.CSSProperties = { padding: "8px 10px", background: "#0f172a", border: "1.5px solid #334155", borderRadius: 8, color: "#e2e8f0", fontSize: 14, minWidth: 0 };
const th: React.CSSProperties = { textAlign: "left", color: "#64748b", fontWeight: 600, padding: "10px 12px", borderBottom: "1px solid #334155", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "10px 12px", borderBottom: "1px solid #0f172a", color: "#e2e8f0", verticalAlign: "top" };
const sub: React.CSSProperties = { display: "block", color: "#94a3b8", fontSize: 12, marginTop: 2 };
const small: React.CSSProperties = { background: "#0f172a", border: "1px solid #334155", color: "#e2e8f0", borderRadius: 6, padding: "4px 10px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
const chip: React.CSSProperties = { ...small, borderRadius: 999, padding: "5px 12px" };
const chipOn: React.CSSProperties = { background: "#0D4B96", borderColor: "#0D4B96", color: "#fff" };
const badge: React.CSSProperties = { color: "#fff", borderRadius: 999, padding: "2px 9px", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap" };
const errBox: React.CSSProperties = { background: "rgba(239,68,68,.1)", border: "1px solid #7f1d1d", color: "#fca5a5", borderRadius: 8, padding: "10px 12px", fontSize: 13, margin: "0 0 12px" };
const box: React.CSSProperties = { background: "#1e293b", border: "1px solid #334155", borderRadius: 10, padding: 12, marginBottom: 12 };
const btnA: React.CSSProperties = { background: "#0D4B96", color: "#fff", borderRadius: 8, padding: "8px 14px", fontWeight: 700, fontSize: 13, textDecoration: "none", display: "inline-block" };
