"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import BookingRow, { type Booking } from "../../../components/BookingRow";


type Direct = { mode: string; eligible: boolean; minLevelLabel: string; criteria: string; portalUrl: string | null };

export default function BookingRequestsPage() {
  const [items, setItems] = useState<Booking[] | null>(null);
  const [direct, setDirect] = useState<Direct | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const load = () => {
    api<{ bookings: Booking[] }>("/api/b2f/bookings?view=open").then((r) => setItems(r.bookings)).catch((e) => setError(e.message));
    api<Direct>("/api/b2f/direct-access").then(setDirect).catch(() => {});
  };
  useEffect(load, []);
  async function apply() {
    setError("");
    try { await api("/api/b2f/direct-access/apply", { method: "POST" }); setMsg("Application sent. Our team will review it."); load(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <>
      <div className="page-head">
        <div><h1>Booking Requests</h1><p>Mode 1 — send your customer&apos;s details; the ZAMRA desk quotes and issues the ticket.</p></div>
        <Link className="btn accent" href="/app/bookings/new">+ New booking request</Link>
      </div>
      {error && <div className="banner bad">{error}</div>}{msg && <div className="banner ok">{msg}</div>}
      {!items ? <p className="muted">Loading…</p> : items.length === 0 ? <div className="card empty">No open requests. <Link href="/app/bookings/new">Send your first booking request</Link>.</div> : (
        <div className="grid">{items.map((b) => <BookingRow key={b.id} b={b} />)}</div>
      )}
      <p className="small" style={{ marginTop: 10 }}><Link href="/app/history">Booking history →</Link></p>

      {direct && (
        <div className="card" style={{ marginTop: 18 }}>
          <div className="row between"><h2 style={{ margin: 0 }}>Mode 2 — Direct booking portal</h2>
            <span className={`badge ${direct.mode === "DIRECT_APPROVED" ? "ok" : direct.mode === "DIRECT_REQUESTED" ? "info" : "mute"}`}>
              {direct.mode === "DIRECT_APPROVED" ? "Approved" : direct.mode === "DIRECT_REQUESTED" ? "Under review" : direct.mode === "DIRECT_REJECTED" ? "Not approved yet" : "Not applied"}</span></div>
          <p className="small muted" style={{ marginTop: 8 }}>{direct.criteria}</p>
          {direct.mode === "DIRECT_APPROVED" && direct.portalUrl ? <a className="btn" href={direct.portalUrl} target="_blank" rel="noreferrer">Open booking portal ↗</a>
            : direct.mode === "DIRECT_REQUESTED" ? null
            : direct.eligible ? <button className="btn ghost" onClick={apply}>Apply for direct access</button>
            : <p className="small">You can apply from <b>{direct.minLevelLabel}</b>. <Link href="/app/ranking">See my ranking</Link></p>}
        </div>
      )}
    </>
  );
}

