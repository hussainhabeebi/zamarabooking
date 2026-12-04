"use client";
// Admin → Leads → one lead: contact the customer, change status, assign, set the follow-up date, add notes;
// every change goes into the history below (docs/crm.md).
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { adminApi } from "../../../../lib/files";
import { money, ui } from "../../../../lib/ui";
import { Badge, ContactButtons, History, LEAD_STATUSES, when, type Activity } from "../lead-ui";

type Lead = {
  id: string; userId: string | null; customerId: string | null; name: string | null; phone: string | null; email: string | null;
  status: string; statusLabel: string; open: boolean; origin: string | null; destination: string | null; departureDate: string | null;
  searches: number; lastSearchAt: string | null; lowestFare: number | null; currency: string | null;
  assignedTo: { id: string; name: string } | null; followUpAt: string | null; source: string; bookingId: string | null; createdAt: string;
};

/** ISO → value for <input type="datetime-local"> in the browser's time. */
const toLocal = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const inDays = (days: number, hour = 10) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.toISOString(); };

export default function LeadPage() {
  const { id } = useParams<{ id: string }>();
  const [lead, setLead] = useState<Lead | null>(null);
  const [history, setHistory] = useState<Activity[]>([]);
  const [staff, setStaff] = useState<{ id: string; name: string }[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    adminApi(`/api/admin/leads/${id}`).then((d) => { setLead(d.lead); setHistory(d.history); setStaff(d.staff); }).catch((e) => setError(e.message));
  }, [id]);

  async function update(body: Record<string, unknown>, done = "Saved") {
    setBusy(true); setError(""); setMsg("");
    try {
      const d = await adminApi(`/api/admin/leads/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      setLead(d.lead); setHistory(d.history); setMsg(done);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  async function addNote() {
    if (!note.trim()) return;
    setBusy(true); setError("");
    try { const d = await adminApi(`/api/admin/leads/${id}/activities`, { method: "POST", body: JSON.stringify({ kind: "NOTE", text: note.trim() }) }); setHistory(d.history); setNote(""); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  if (!lead) return <div><Link href="/leads" style={{ color: "#93c5fd" }}>← Leads</Link>{error ? <p style={ui.err}>{error}</p> : <p style={ui.muted}>Loading…</p>}</div>;
  const route = lead.origin ? `${lead.origin}–${lead.destination}` : null;

  return (
    <div style={{ maxWidth: 1100 }}>
      <Link href="/leads" style={{ color: "#93c5fd", fontSize: 13 }}>← Leads</Link>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start", margin: "8px 0 16px" }}>
        <div>
          <h1 style={ui.h1}>{lead.name ?? "Lead"} {lead.customerId && <Link href={`/customers/${lead.customerId}`} style={{ color: "#93c5fd" }}>{lead.customerId}</Link>}</h1>
          <p style={{ ...ui.sub, margin: 0 }}>{lead.phone ?? "no mobile"} · {lead.email ?? "no email"} · {lead.source === "MANUAL" ? "added by hand" : "created automatically"} {when(lead.createdAt)}</p>
        </div>
        <ContactButtons leadId={lead.id} phone={lead.phone} email={lead.email} name={lead.name} route={route} onLogged={setHistory} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
        <section style={ui.card}>
          <h2 style={ui.h2}>Interest</h2>
          <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "6px 14px", ...ui.text }}>
            <dt style={ui.muted}>Route</dt><dd>{lead.origin ? `${lead.origin} → ${lead.destination}` : "—"}</dd>
            <dt style={ui.muted}>Travel date</dt><dd>{lead.departureDate ?? "—"}</dd>
            <dt style={ui.muted}>Searches</dt><dd>{lead.searches || "—"}</dd>
            <dt style={ui.muted}>Lowest fare seen</dt><dd>{lead.lowestFare === null ? "—" : money(lead.lowestFare, lead.currency ?? "INR")}</dd>
            <dt style={ui.muted}>Last search</dt><dd>{when(lead.lastSearchAt)}</dd>
            {lead.bookingId && <><dt style={ui.muted}>Booking</dt><dd><Link href={`/bookings/${lead.bookingId}`} style={{ color: "#4ade80" }}>Open booking</Link></dd></>}
          </dl>
        </section>

        <section style={ui.card}>
          <h2 style={ui.h2}>Status & follow-up</h2>
          <div style={{ marginBottom: 10 }}><Badge status={lead.status} label={lead.statusLabel} /></div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
            {LEAD_STATUSES.filter(([k]) => k !== lead.status).map(([k, l]) => (
              <button key={k} style={ui.chip(false)} disabled={busy} onClick={() => void update({ status: k }, `Status: ${l}`)}>{l}</button>
            ))}
          </div>
          <label style={ui.label}>Assigned to
            <select style={ui.input} value={lead.assignedTo?.id ?? ""} disabled={busy} onChange={(e) => void update({ assignedTo: e.target.value || null }, "Assigned")}>
              <option value="">Nobody</option>
              {lead.assignedTo && !staff.some((s) => s.id === lead.assignedTo!.id) && <option value={lead.assignedTo.id}>{lead.assignedTo.name}</option>}
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          {lead.open && (
            <div style={{ marginTop: 12 }}>
              <label style={ui.label}>Next follow-up
                <input style={ui.input} type="datetime-local" value={toLocal(lead.followUpAt)} disabled={busy}
                  onChange={(e) => e.target.value && void update({ followUpAt: new Date(e.target.value).toISOString() }, "Follow-up set")} />
              </label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                {[["Tomorrow", 1], ["In 3 days", 3], ["Next week", 7]].map(([l, d]) => (
                  <button key={l} style={ui.chip(false)} disabled={busy} onClick={() => void update({ followUpAt: inDays(Number(d)) }, `Follow-up: ${l}`)}>{l}</button>
                ))}
                {lead.followUpAt && <button style={ui.chip(false)} disabled={busy} onClick={() => void update({ followUpAt: null }, "Follow-up cleared")}>Clear</button>}
              </div>
            </div>
          )}
          {msg && <p style={ui.ok}>{msg}</p>}
          {error && <p style={ui.err}>{error}</p>}
        </section>
      </div>

      <section style={ui.card}>
        <h2 style={ui.h2}>History</h2>
        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <textarea style={{ ...ui.input, flex: 1, minHeight: 54 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note: what the customer said, price asked, next step…" />
          <button style={ui.btn} disabled={busy || !note.trim()} onClick={() => void addNote()}>Add note</button>
        </div>
        <History items={history} />
      </section>
    </div>
  );
}
