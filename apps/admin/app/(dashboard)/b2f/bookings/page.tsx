"use client";
// Admin → ZAMRA B2F → Booking requests: the ticketing desk for Mode 1 (central booking through ZAMRA).
import { useCallback, useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import { Field, Modal, Page, Pager, Pill, REQ_STATUS, b2fApi, day, input, levelLabel, when } from "../../../../lib/b2f";

type Booking = { id: string; requestCode: string; status: string; customerName: string; customerPhone: string; customerEmail: string | null; tripType: string;
  origin: string; destination: string; departDate: string; returnDate: string | null; adults: number; children: number; infants: number; cabin: string | null;
  preferredAirline: string | null; passengers: { type: string; title?: string; firstName: string; lastName: string; dob?: string; passport?: string }[] | null;
  notes: string | null; quotedFare: number | null; currency: string; quoteNote: string | null; pnr: string | null; ticketNumbers: string | null; airline: string | null;
  createdAt: string; updatedAt: string; freelancer?: { id: string; code: string; name: string; phone: string; starLevel: string } };

const FILTERS: [string, string][] = [["OPEN", "Open"], ["SUBMITTED", "New"], ["APPROVED", "Approved — issue"], ["QUOTED", "Quoted"], ["TICKETED", "Ticketed"], ["", "All"]];

export default function BookingsPage() {
  const [status, setStatus] = useState("OPEN");
  const [q, setQ] = useState("");
  const [p, setP] = useState(1);
  const [d, setD] = useState<{ bookings: Booking[]; total: number; pageSize: number; counts: Record<string, number> } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(p) }); if (status) qs.set("status", status); if (q.trim()) qs.set("q", q.trim());
    b2fApi(`/bookings?${qs}`).then(setD).catch((e) => setError(e.message));
  }, [p, status, q]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { const id = new URLSearchParams(window.location.search).get("id"); if (id) setOpen(id); }, []);
  const count = (k: string) => (k === "OPEN" ? ["SUBMITTED", "IN_PROGRESS", "QUOTED", "APPROVED"].reduce((a, s) => a + (d?.counts[s] ?? 0), 0) : k ? d?.counts[k] ?? 0 : null);
  return (
    <Page title="Booking requests" sub="Mode 1 — freelancers send customer details, ZAMRA quotes the fare and issues the ticket. Every update reaches the freelancer on the website and WhatsApp.">
      {error && <div style={ui.err}>{error}</div>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {FILTERS.map(([k, l]) => { const n = count(k); return <button key={k} style={ui.chip(status === k)} onClick={() => { setStatus(k); setP(1); }}>{l}{n !== null ? ` (${n})` : ""}</button>; })}
        <input style={{ ...ui.input, flex: 1, minWidth: 200 }} placeholder="Search BR number, customer, mobile, PNR, freelancer" value={q} onChange={(e) => { setQ(e.target.value); setP(1); }} />
      </div>
      <div style={{ ...ui.card, overflowX: "auto" }}>
        {!d ? <p style={ui.muted}>Loading…</p> : d.bookings.length === 0 ? <p style={ui.muted}>No requests here.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>{["Request", "Customer", "Journey", "Freelancer", "Status", "Fare / PNR", "Updated"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{d.bookings.map((b) => (
              <tr key={b.id} style={{ cursor: "pointer" }} onClick={() => setOpen(b.id)}>
                <td style={ui.td}><b>{b.requestCode}</b><br /><span style={ui.muted}>{when(b.createdAt)}</span></td>
                <td style={ui.td}>{b.customerName}<br /><span style={ui.muted}>{b.customerPhone}</span></td>
                <td style={ui.td}>{b.origin} → {b.destination}<br /><span style={ui.muted}>{day(b.departDate)}{b.returnDate ? ` – ${day(b.returnDate)}` : ""} · {b.adults + b.children + b.infants} pax</span></td>
                <td style={ui.td}>{b.freelancer?.code} {b.freelancer?.name}<br /><span style={ui.muted}>{levelLabel(b.freelancer?.starLevel ?? "")}</span></td>
                <td style={ui.td}><Pill text={REQ_STATUS[b.status]?.[0] ?? b.status} color={REQ_STATUS[b.status]?.[1] ?? "#94a3b8"} /></td>
                <td style={ui.td}>{b.quotedFare ? money(b.quotedFare, b.currency) : "—"}{b.pnr && <><br /><span style={ui.muted}>PNR {b.pnr}</span></>}</td>
                <td style={ui.td}>{when(b.updatedAt)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {d && <Pager page={p} total={d.total} pageSize={d.pageSize} onPage={setP} />}
      </div>
      {open && <BookingDesk id={open} onClose={() => { setOpen(null); load(); }} />}
    </Page>
  );
}

function BookingDesk({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<{ booking: Booking; freelancer: any; events: any[]; wallet?: { balance: number; paid: number; refunded: number } } | null>(null);
  const [f, setF] = useState({ quotedFare: "", quoteNote: "", airline: "", pnr: "", ticketNumbers: "", message: "" });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => b2fApi(`/bookings/${id}`).then((r) => {
    setD(r);
    const b = r.booking as Booking;
    setF({ quotedFare: b.quotedFare ? String(b.quotedFare) : "", quoteNote: b.quoteNote ?? "", airline: b.airline ?? "", pnr: b.pnr ?? "", ticketNumbers: b.ticketNumbers ?? "", message: "" });
  }).catch((e) => setMsg({ err: e.message })), [id]);
  useEffect(() => { load(); }, [load]);
  async function send(status?: string) {
    if (!d) return;
    const b = d.booking;
    const body: Record<string, unknown> = { message: f.message };
    if (f.quotedFare !== (b.quotedFare ? String(b.quotedFare) : "")) body.quotedFare = f.quotedFare;
    if (f.quoteNote !== (b.quoteNote ?? "")) body.quoteNote = f.quoteNote;
    if (f.airline !== (b.airline ?? "")) body.airline = f.airline;
    if (f.pnr !== (b.pnr ?? "")) body.pnr = f.pnr;
    if (f.ticketNumbers !== (b.ticketNumbers ?? "")) body.ticketNumbers = f.ticketNumbers;
    if (status) body.status = status;
    if (status === "CANCELLED" || status === "REJECTED") { const why = prompt("Reason (sent to the freelancer):", f.message); if (why === null) return; body.message = why; }
    setBusy(true); setMsg({});
    try { await b2fApi(`/bookings/${id}`, "PATCH", body); setMsg({ ok: "Saved — the freelancer has been told." }); await load(); } catch (e) { setMsg({ err: (e as Error).message }); } finally { setBusy(false); }
  }
  async function refund() {
    if (!d?.wallet) return;
    const a = prompt(`Refund to ${d.freelancer.name}'s wallet (paid ${money(d.wallet.paid, "INR")}). Amount:`, String(d.wallet.paid));
    if (a === null) return;
    const note = d.wallet.paid !== Number(a) ? prompt("Reason for the deduction (the freelancer sees it):") ?? "" : "";
    setBusy(true); setMsg({});
    try { const r = await b2fApi(`/bookings/${id}/refund`, "POST", { amount: Number(a), note }); setMsg({ ok: `Refunded — wallet balance ${money(r.balance, "INR")}. The freelancer has been told.` }); await load(); }
    catch (e) { setMsg({ err: (e as Error).message }); } finally { setBusy(false); }
  }
  if (!d) return <Modal title="Booking request" onClose={onClose}><p style={ui.muted}>{msg.err ?? "Loading…"}</p></Modal>;
  const b = d.booking;
  const closed = ["TICKETED", "CANCELLED", "REJECTED"].includes(b.status);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={`${b.requestCode} · ${b.origin} → ${b.destination}`} onClose={onClose} width={960}>
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 14 }}>
        <div>
          <div style={{ ...ui.card, background: "#0f172a" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}><h2 style={{ ...ui.h2, margin: 0 }}>Journey</h2><Pill text={REQ_STATUS[b.status]?.[0] ?? b.status} color={REQ_STATUS[b.status]?.[1] ?? "#94a3b8"} /></div>
            <div style={{ ...ui.text, lineHeight: 1.8, marginTop: 8 }}>
              {b.tripType === "ROUND_TRIP" ? "Return" : b.tripType === "MULTI_CITY" ? "Multi-city" : "One way"} · {b.origin} → {b.destination}<br />
              Depart {day(b.departDate)}{b.returnDate ? ` · Return ${day(b.returnDate)}` : ""}<br />
              {b.adults} adult(s){b.children ? `, ${b.children} child(ren)` : ""}{b.infants ? `, ${b.infants} infant(s)` : ""}{b.cabin ? ` · ${b.cabin}` : ""}{b.preferredAirline ? ` · prefers ${b.preferredAirline}` : ""}
            </div>
            {b.notes && <p style={{ ...ui.muted, whiteSpace: "pre-line", color: "#cbd5e1" }}>Note: {b.notes}</p>}
          </div>
          <div style={{ ...ui.card, background: "#0f172a" }}>
            <h2 style={ui.h2}>Customer</h2>
            <div style={ui.text}>{b.customerName} · <a style={{ color: "#60a5fa" }} href={`tel:${b.customerPhone}`}>{b.customerPhone}</a>{b.customerEmail ? ` · ${b.customerEmail}` : ""}</div>
            {b.passengers?.length ? (
              <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8 }}><thead><tr>{["Type", "Name", "DOB", "Passport"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
                <tbody>{b.passengers.map((x, i) => <tr key={i}><td style={ui.td}>{x.type}</td><td style={ui.td}>{[x.title, x.firstName, x.lastName].filter(Boolean).join(" ")}</td><td style={ui.td}>{x.dob ?? "—"}</td><td style={ui.td}>{x.passport ?? "—"}</td></tr>)}</tbody></table>
            ) : <p style={ui.muted}>Passenger names not given yet.</p>}
          </div>
          <div style={{ ...ui.card, background: "#0f172a" }}>
            <h2 style={ui.h2}>Freelancer</h2>
            <div style={ui.text}><b>{d.freelancer.freelancerCode}</b> {d.freelancer.name} · {d.freelancer.starLabel}</div>
            <div style={ui.muted}>{d.freelancer.phone}{d.freelancer.city ? ` · ${d.freelancer.city}` : ""}</div>
            <a style={{ color: "#4ade80", fontSize: 13 }} target="_blank" rel="noreferrer" href={`https://wa.me/${String(d.freelancer.phone).replace(/\D/g, "")}?text=${encodeURIComponent(`Hi ${d.freelancer.name}, about ${b.requestCode} (${b.customerName}, ${b.origin} → ${b.destination}): `)}`}>WhatsApp the freelancer</a>
          </div>
        </div>
        <div>
          <div style={{ ...ui.card, background: "#0f172a" }}>
            <h2 style={ui.h2}>Quote & ticket</h2>
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <Field label={`Total fare (${b.currency})`}><input type="number" min={0} style={input} value={f.quotedFare} onChange={set("quotedFare")} /></Field>
                <Field label="Airline"><input style={input} value={f.airline} onChange={set("airline")} /></Field>
              </div>
              <Field label="Quote details (flights, baggage, fare rules)"><textarea style={{ ...input, minHeight: 70 }} value={f.quoteNote} onChange={set("quoteNote")} /></Field>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 8 }}>
                <Field label="PNR"><input style={input} value={f.pnr} onChange={set("pnr")} /></Field>
                <Field label="Ticket number(s)"><input style={input} value={f.ticketNumbers} onChange={set("ticketNumbers")} /></Field>
              </div>
              <Field label="Message to the freelancer"><textarea style={{ ...input, minHeight: 60 }} value={f.message} onChange={set("message")} placeholder="Optional" /></Field>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {b.status === "SUBMITTED" && <button style={ui.ghost} disabled={busy} onClick={() => send("IN_PROGRESS")}>Start — checking fares</button>}
                {!closed && <button style={ui.btn} disabled={busy} onClick={() => send("QUOTED")}>{b.status === "QUOTED" ? "Re-send quote" : "Send fare quote"}</button>}
                {!closed && <button style={{ ...ui.btn, background: "#15803d" }} disabled={busy} onClick={() => send("TICKETED")}>Mark ticketed</button>}
                <button style={ui.ghost} disabled={busy} onClick={() => send()}>Save / send message</button>
                {!closed && <button style={ui.ghost} disabled={busy} onClick={() => send("REJECTED")}>Not possible</button>}
                {!closed && <button style={ui.ghost} disabled={busy} onClick={() => send("CANCELLED")}>Cancel</button>}
              </div>
              {b.status === "QUOTED" && <p style={ui.muted}>Waiting for the freelancer to approve the fare. They get a reminder after 24 hours.</p>}
              {b.status === "APPROVED" && <p style={{ ...ui.text, color: "#c4b5fd" }}>The freelancer approved the fare — issue the ticket, then enter the PNR and mark it ticketed.</p>}
              {d.wallet && d.wallet.paid > 0 && (
                <div style={{ ...ui.text, borderTop: "1px solid #1e293b", paddingTop: 8 }}>
                  💳 Paid <b>{money(d.wallet.paid, "INR")}</b> from the freelancer&apos;s wallet{d.wallet.refunded ? <> · refunded <b>{money(d.wallet.refunded, "INR")}</b></> : ""}. The fare can no longer be changed.
                  {!d.wallet.refunded && (b.status === "CANCELLED" || b.status === "REJECTED") && <div style={{ marginTop: 6 }}><button style={ui.btn} disabled={busy} onClick={refund}>Refund to wallet</button></div>}
                  {!d.wallet.refunded && !(b.status === "CANCELLED" || b.status === "REJECTED") && <div style={ui.muted}>To refund: mark it Cancelled or Not possible first.</div>}
                </div>
              )}
              {d.wallet && !d.wallet.paid && b.status === "QUOTED" && <p style={ui.muted}>Freelancer wallet balance: {money(d.wallet.balance, "INR")}</p>}
            </div>
          </div>
          <div style={{ ...ui.card, background: "#0f172a" }}>
            <h2 style={ui.h2}>Timeline</h2>
            {d.events.map((e) => (
              <div key={e.id} style={{ borderLeft: `3px solid ${e.actor === "STAFF" ? "#0D4B96" : e.actor === "FREELANCER" ? "#4ade80" : "#475569"}`, padding: "4px 10px", marginBottom: 8 }}>
                <div style={ui.muted}>{when(e.createdAt)} · {e.actor === "STAFF" ? e.staff ?? "ZAMRA staff" : e.actor === "FREELANCER" ? "Freelancer" : "System"}{e.toStatus ? ` · ${REQ_STATUS[e.toStatus]?.[0] ?? e.toStatus}` : ""}</div>
                {e.text && <div style={{ ...ui.text, whiteSpace: "pre-line" }}>{e.text}</div>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
