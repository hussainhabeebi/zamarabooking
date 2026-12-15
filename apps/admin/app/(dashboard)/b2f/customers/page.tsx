"use client";
// Admin → ZAMRA B2F → Customers: every freelancer's customer list (read-only) with booking and follow-up status.
import { useCallback, useEffect, useState } from "react";
import { ui } from "../../../../lib/ui";
import { Page, Pager, Pill, b2fApi, day, when } from "../../../../lib/b2f";

const BOOKING: Record<string, [string, string]> = { ENQUIRY: ["Enquiry", "#60a5fa"], QUOTED: ["Quoted", "#f59e0b"], BOOKED: ["Booked", "#4ade80"], TRAVELLED: ["Travelled", "#a78bfa"], LOST: ["Lost", "#94a3b8"] };
const FOLLOW: Record<string, string> = { PENDING: "Follow-up pending", CONTACTED: "Contacted", INTERESTED: "Interested", NOT_INTERESTED: "Not interested", DONE: "Done" };

export default function CustomersPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [freelancerId, setFreelancerId] = useState("");
  const [p, setP] = useState(1);
  const [d, setD] = useState<{ customers: any[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { const f = new URLSearchParams(window.location.search).get("freelancerId"); if (f) setFreelancerId(f); }, []);
  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(p) }); if (q.trim()) qs.set("q", q.trim()); if (status) qs.set("bookingStatus", status); if (freelancerId) qs.set("freelancerId", freelancerId);
    b2fApi(`/customers?${qs}`).then(setD).catch((e) => setError(e.message));
  }, [p, q, status, freelancerId]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  return (
    <Page title="Customers" sub="Customers saved by freelancers, with booking and follow-up status. Freelancers get a WhatsApp reminder on each follow-up date.">
      {error && <div style={ui.err}>{error}</div>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {[["", "All"], ...Object.entries(BOOKING).map(([k, [l]]) => [k, l])].map(([k, l]) => <button key={k} style={ui.chip(status === k)} onClick={() => { setStatus(k); setP(1); }}>{l}</button>)}
        <input style={{ ...ui.input, flex: 1, minWidth: 200 }} placeholder="Search name, mobile, email" value={q} onChange={(e) => { setQ(e.target.value); setP(1); }} />
        {freelancerId && <button style={ui.ghost} onClick={() => setFreelancerId("")}>Show every freelancer ✕</button>}
      </div>
      <div style={{ ...ui.card, overflowX: "auto" }}>
        {!d ? <p style={ui.muted}>Loading…</p> : d.customers.length === 0 ? <p style={ui.muted}>No customers.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>{["Customer", "Journey", "Passengers", "Booking", "Follow-up", "Freelancer", "Updated"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{d.customers.map((x) => (
              <tr key={x.id}>
                <td style={ui.td}><b>{x.name}</b><br /><span style={ui.muted}>{x.phone}{x.email ? ` · ${x.email}` : ""}</span></td>
                <td style={ui.td}>{x.origin || x.destination ? `${x.origin ?? "?"} → ${x.destination ?? "?"}` : "—"}<br /><span style={ui.muted}>{x.travelDate ? day(x.travelDate) : ""}</span></td>
                <td style={ui.td}>{x.passengers?.length ?? 0}</td>
                <td style={ui.td}><Pill text={BOOKING[x.bookingStatus]?.[0] ?? x.bookingStatus} color={BOOKING[x.bookingStatus]?.[1] ?? "#94a3b8"} /></td>
                <td style={ui.td}>{FOLLOW[x.followUpStatus] ?? x.followUpStatus}<br /><span style={ui.muted}>{x.followUpAt ? day(x.followUpAt) : ""}</span></td>
                <td style={ui.td}><button style={{ ...ui.ghost, padding: "4px 8px" }} onClick={() => { setFreelancerId(x.freelancer.id); setP(1); }}>{x.freelancer.code}</button> {x.freelancer.name}</td>
                <td style={ui.td}>{when(x.updatedAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {d && <Pager page={p} total={d.total} pageSize={d.pageSize} onPage={setP} />}
      </div>
    </Page>
  );
}
