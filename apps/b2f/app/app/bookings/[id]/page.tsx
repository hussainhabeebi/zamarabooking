"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { STATUS_LABEL, api, fmtDate, fmtDateTime, money, moneyExact } from "../../../../lib/api";
import { Status } from "../../../../components/Shell";
import type { Booking } from "../../../../components/BookingRow";

type WalletInfo = { payQuotes: boolean; balance: number; paid: number; refunded: number };
type Event = { id: string; actor: string; text: string | null; fromStatus: string | null; toStatus: string | null; createdAt: string };

export default function BookingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<{ booking: Booking; events: Event[]; wallet?: WalletInfo } | null>(null);
  const [low, setLow] = useState<{ shortfall: number } | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api(`/api/b2f/bookings/${id}`).then(setD).catch((e) => setError(e.message)); }, [id]);
  useEffect(() => { load(); }, [load]);
  async function act(action: string) {
    if (action === "cancel" && !confirm("Cancel this booking request?")) return;
    setBusy(true); setError(""); setLow(null);
    try { await api(`/api/b2f/bookings/${id}/action`, { json: { action, message } }); setMessage(""); load(); }
    catch (e) {
      const data = (e as { data?: { code?: string; shortfall?: number } }).data;
      if (data?.code === "WALLET_LOW") setLow({ shortfall: Number(data.shortfall ?? 0) });
      setError((e as Error).message); load();
    } finally { setBusy(false); }
  }
  if (!d) return error ? <div className="banner bad">{error}</div> : <p className="muted">Loading…</p>;
  const b = d.booking;
  const w = d.wallet;
  const payFromWallet = !!w?.payQuotes && b.quotedFare !== null;
  const open = ["SUBMITTED", "IN_PROGRESS", "QUOTED", "APPROVED"].includes(b.status);
  return (
    <>
      <Link href={open ? "/app/bookings" : "/app/history"} className="small">← {open ? "Booking Requests" : "Booking History"}</Link>
      <div className="page-head" style={{ marginTop: 6 }}>
        <div><h1>{b.origin} → {b.destination}</h1><p>{b.requestCode} · {b.customerName} · sent {fmtDateTime(b.createdAt)}</p></div>
        <Status s={b.status} />
      </div>
      {error && <div className="banner bad">{error}</div>}
      {b.status === "QUOTED" && (
        <div className="card" style={{ borderColor: "#fde68a", background: "#fffbeb" }}>
          <div className="small muted">Fare quoted by ZAMRA</div>
          <div style={{ fontSize: 30, fontWeight: 800 }}>{money(b.quotedFare, b.currency)}</div>
          {b.quoteNote && <p className="small" style={{ whiteSpace: "pre-line" }}>{b.quoteNote}</p>}
          <p className="tiny muted">Fares can change until the ticket is issued. Confirm with your customer, then approve.</p>
          {payFromWallet && w && (
            <p className="small" style={{ margin: "0 0 10px" }}>Wallet balance: <b>{moneyExact(w.balance)}</b>
              {w.balance < Number(b.quotedFare) && <> · <span style={{ color: "#b91c1c" }}>top up {moneyExact(Number(b.quotedFare) - w.balance)} more to approve</span></>}</p>
          )}
          {low && <p className="small" style={{ margin: "0 0 10px" }}><Link className="btn sm" href={`/app/wallet?amount=${Math.ceil(low.shortfall)}`}>Top up {moneyExact(low.shortfall)} by UPI</Link></p>}
          <div className="row">
            <button className="btn accent" disabled={busy} onClick={() => { if (!payFromWallet || confirm(`Pay ${money(b.quotedFare, b.currency)} from your wallet and ask ZAMRA to issue the ticket?`)) act("approve"); }}>
              {payFromWallet ? `Approve & pay ${money(b.quotedFare, b.currency)} from wallet` : "Approve fare — issue ticket"}</button>
            {payFromWallet && w && w.balance < Number(b.quotedFare) && !low && <Link className="btn sm" href={`/app/wallet?amount=${Math.ceil(Number(b.quotedFare) - w.balance)}`}>Top up wallet</Link>}
            <button className="btn danger" disabled={busy} onClick={() => act("cancel")}>Cancel request</button>
          </div>
        </div>
      )}
      {!!w?.paid && (
        <div className="banner info small">Paid {moneyExact(w.paid)} from your wallet.{w.refunded ? ` Refunded ${moneyExact(w.refunded)} to your wallet.` : ""}
          {" "}<Link href="/app/wallet">My Wallet</Link></div>
      )}
      {b.status === "TICKETED" && (
        <div className="card" style={{ borderColor: "#bbf7d0", background: "#f0fdf4" }}>
          <h2>Ticket issued ✈️</h2>
          <div className="grid-3">
            <div><div className="tiny muted">PNR</div><b style={{ fontSize: 20, letterSpacing: ".08em" }}>{b.pnr}</b></div>
            {b.ticketNumbers && <div><div className="tiny muted">Ticket number(s)</div><b>{b.ticketNumbers}</b></div>}
            {b.quotedFare !== null && <div><div className="tiny muted">Fare</div><b>{money(b.quotedFare, b.currency)}</b></div>}
          </div>
        </div>
      )}
      <div className="grid-2" style={{ marginTop: 14, alignItems: "start" }}>
        <div className="card">
          <h2>Request details</h2>
          <table className="t"><tbody>
            <tr><td className="muted">Trip</td><td>{b.tripType.replace("_", " ").toLowerCase()} · {b.cabin.replace("_", " ").toLowerCase()}</td></tr>
            <tr><td className="muted">Travel date</td><td>{fmtDate(b.departDate)}{b.returnDate ? ` — return ${fmtDate(b.returnDate)}` : ""}</td></tr>
            <tr><td className="muted">Passengers</td><td>{b.adults} adult(s){b.children ? `, ${b.children} child(ren)` : ""}{b.infants ? `, ${b.infants} infant(s)` : ""}</td></tr>
            <tr><td className="muted">Customer</td><td>{b.customerName}{b.customerPhone ? ` · ${b.customerPhone}` : ""}{b.customerEmail ? ` · ${b.customerEmail}` : ""}</td></tr>
            {b.preferredAirline && <tr><td className="muted">Preferred airline</td><td>{b.preferredAirline}</td></tr>}
            {b.airline && <tr><td className="muted">Airline</td><td>{b.airline}</td></tr>}
            {b.notes && <tr><td className="muted">Notes</td><td style={{ whiteSpace: "pre-line" }}>{b.notes}</td></tr>}
          </tbody></table>
          {!!b.passengers?.length && <><h3 style={{ marginTop: 14 }}>Passenger list</h3><ul className="list">{b.passengers.map((p, i) =>
            <li key={i} className="small">{p.title} {p.firstName} {p.lastName} <span className="muted">({p.type}{p.dob ? ` · ${fmtDate(p.dob)}` : ""}{p.passport ? ` · ${p.passport}` : ""})</span></li>)}</ul></>}
          {open && b.status !== "QUOTED" && !(w?.paid && !w.refunded) && <button className="btn danger sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => act("cancel")}>Cancel request</button>}
        </div>
        <div className="card">
          <h2>Updates</h2>
          <ul className="timeline">{d.events.map((e) => (
            <li key={e.id} className={e.actor === "STAFF" ? "staff" : ""}>
              <div className="small"><b>{e.actor === "STAFF" ? "ZAMRA desk" : e.actor === "FREELANCER" ? "You" : "System"}</b>{e.toStatus && <> · {STATUS_LABEL[e.toStatus] ?? e.toStatus}</>}</div>
              {e.text && <div className="small" style={{ whiteSpace: "pre-line" }}>{e.text}</div>}
              <div className="tiny muted">{fmtDateTime(e.createdAt)}</div>
            </li>
          ))}</ul>
          <div className="form" style={{ marginTop: 8 }}>
            <label className="field">Message the ticketing desk<textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Ask a question or add details…" /></label>
            <button className="btn sm" disabled={busy || !message.trim()} onClick={() => act("message")}>Send message</button>
          </div>
        </div>
      </div>
    </>
  );
}
