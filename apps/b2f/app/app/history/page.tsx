"use client";
import { useEffect, useState } from "react";
import { api, money } from "../../../lib/api";
import BookingRow, { type Booking } from "../../../components/BookingRow";

export default function HistoryPage() {
  const [items, setItems] = useState<Booking[] | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { api<{ bookings: Booking[] }>("/api/b2f/bookings?view=history").then((r) => setItems(r.bookings)).catch((e) => setError(e.message)); }, []);
  const shown = (items ?? []).filter((b) => !filter || b.status === filter);
  const ticketed = (items ?? []).filter((b) => b.status === "TICKETED");
  return (
    <>
      <div className="page-head"><div><h1>Booking History</h1><p>Tickets issued and closed requests.</p></div></div>
      {error && <div className="banner bad">{error}</div>}
      {items && <div className="stats-grid three" style={{ marginBottom: 14 }}>
        <div className="stat"><div className="v">{ticketed.length}</div><div className="l">Tickets issued</div></div>
        <div className="stat"><div className="v">{money(ticketed.reduce((a, b) => a + (b.quotedFare ?? 0), 0))}</div><div className="l">Ticketed value</div></div>
        <div className="stat"><div className="v">{ticketed.reduce((a, b) => a + b.adults + b.children + b.infants, 0)}</div><div className="l">Passengers flown</div></div>
      </div>}
      <div className="tabs">{[["", "All"], ["TICKETED", "Ticketed"], ["CANCELLED", "Cancelled"], ["REJECTED", "Not possible"]].map(([k, l]) =>
        <button key={k} className={`tab ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {!items ? <p className="muted">Loading…</p> : shown.length === 0 ? <div className="card empty">Nothing here yet.</div> : <div className="grid">{shown.map((b) => <BookingRow key={b.id} b={b} />)}</div>}
    </>
  );
}
