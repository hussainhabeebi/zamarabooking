"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { STATUS_LABEL, api, fmtDate } from "../../../lib/api";
import { Status } from "../../../components/Shell";

type Pax = { type: "ADT" | "CHD" | "INF"; title?: string; firstName: string; lastName: string; dob?: string; passport?: string };
type Customer = { id: string; name: string; phone: string | null; email: string | null; origin: string | null; destination: string | null; travelDate: string | null;
  passengers: Pax[] | null; bookingStatus: string; followUpStatus: string; followUpAt: string | null; notes: string | null; updatedAt: string };
const BOOKING = ["ENQUIRY", "QUOTED", "BOOKED", "TRAVELLED", "LOST"];
const FOLLOW = ["PENDING", "CONTACTED", "INTERESTED", "NOT_INTERESTED", "DONE"];
const today = () => new Date().toISOString().slice(0, 10);

export default function CustomersPage() {
  const [items, setItems] = useState<Customer[] | null>(null);
  const [q, setQ] = useState("");
  const [onlyDue, setOnlyDue] = useState(false);
  const [edit, setEdit] = useState<Partial<Customer> | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    if (onlyDue) p.set("followup", "today");
    api<{ customers: Customer[] }>(`/api/b2f/customers?${p}`).then((r) => setItems(r.customers)).catch((e) => setError(e.message));
  }, [q, onlyDue]);
  useEffect(() => { if (new URLSearchParams(window.location.search).get("followup") === "today") setOnlyDue(true); }, []);
  useEffect(() => { load(); }, [onlyDue]); // eslint-disable-line react-hooks/exhaustive-deps

  async function quick(c: Customer, patch: Partial<Customer>) {
    try { await api(`/api/b2f/customers/${c.id}`, { method: "PATCH", json: patch }); load(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <>
      <div className="page-head"><div><h1>My Customers</h1><p>Customer details, travel plans, passengers and follow-ups.</p></div>
        <button className="btn accent" onClick={() => setEdit({ bookingStatus: "ENQUIRY", followUpStatus: "PENDING", passengers: [] })}>+ Add customer</button></div>
      {error && <div className="banner bad">{error}</div>}
      <form className="row" onSubmit={(e) => { e.preventDefault(); load(); }} style={{ marginBottom: 12 }}>
        <input className="grow" style={{ maxWidth: 360 }} placeholder="Search name, mobile or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn ghost sm">Search</button>
        <label className="check"><input type="checkbox" checked={onlyDue} onChange={(e) => setOnlyDue(e.target.checked)} /> Follow-ups due</label>
      </form>
      {!items ? <p className="muted">Loading…</p> : items.length === 0 ? <div className="card empty">{q || onlyDue ? "No customers match." : "No customers yet. Add your first customer."}</div> : (
        <div className="grid">{items.map((c) => {
          const due = c.followUpAt && c.followUpAt <= today() && !["NOT_INTERESTED", "DONE"].includes(c.followUpStatus);
          return (
            <div key={c.id} className="card">
              <div className="row between">
                <div className="grow">
                  <b>{c.name}</b> <Status s={c.bookingStatus} />
                  <div className="small muted">{[c.phone, c.email].filter(Boolean).join(" · ") || "No contact saved"}</div>
                  {(c.origin || c.destination) && <div className="small">{c.origin ?? "?"} → {c.destination ?? "?"}{c.travelDate ? ` · ${fmtDate(c.travelDate)}` : ""}{c.passengers?.length ? ` · ${c.passengers.length} passenger(s)` : ""}</div>}
                  <div className="small" style={{ marginTop: 4 }}>Follow-up: <Status s={c.followUpStatus} />{c.followUpAt && <span className={due ? "badge bad" : "tiny muted"} style={{ marginLeft: 6 }}>{due ? "Due " : ""}{fmtDate(c.followUpAt)}</span>}</div>
                  {c.notes && <div className="tiny muted" style={{ marginTop: 4, whiteSpace: "pre-line" }}>{c.notes}</div>}
                </div>
                <div className="row">
                  {c.phone && <a className="btn sm" style={{ background: "#25D366" }} href={`https://wa.me/${c.phone.replace(/\D/g, "").replace(/^(\d{10})$/, "91$1")}`} target="_blank" rel="noreferrer">WhatsApp</a>}
                  <Link className="btn ghost sm" href={`/app/bookings/new?customer=${c.id}`}>Booking request</Link>
                  <button className="btn ghost sm" onClick={() => setEdit(c)}>Edit</button>
                </div>
              </div>
              {due && <div className="row" style={{ marginTop: 8 }}>
                <button className="btn ghost sm" onClick={() => quick(c, { followUpStatus: "CONTACTED" })}>Mark contacted</button>
                <button className="btn ghost sm" onClick={() => { const d = new Date(); d.setDate(d.getDate() + 3); quick(c, { followUpAt: d.toISOString().slice(0, 10) }); }}>Remind in 3 days</button>
                <button className="btn ghost sm" onClick={() => quick(c, { followUpStatus: "DONE" })}>Done</button>
              </div>}
            </div>
          );
        })}</div>
      )}
      {edit && <CustomerModal c={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </>
  );
}

function CustomerModal({ c, onClose, onSaved }: { c: Partial<Customer>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Partial<Customer>>(c);
  const [pax, setPax] = useState<Pax[]>(c.passengers ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof Customer) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const setP = (i: number, k: keyof Pax, v: string) => setPax(pax.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const json = { name: f.name, phone: f.phone, email: f.email, origin: f.origin, destination: f.destination, travelDate: f.travelDate, followUpAt: f.followUpAt,
      bookingStatus: f.bookingStatus, followUpStatus: f.followUpStatus, notes: f.notes, passengers: pax };
    try {
      if (c.id) await api(`/api/b2f/customers/${c.id}`, { method: "PATCH", json }); else await api("/api/b2f/customers", { json });
      onSaved();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  async function remove() {
    if (!c.id || !confirm(`Delete ${c.name}?`)) return;
    await api(`/api/b2f/customers/${c.id}`, { method: "DELETE" }).catch(() => {}); onSaved();
  }
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal form" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="row between"><h2 style={{ margin: 0 }}>{c.id ? "Edit customer" : "Add customer"}</h2><button type="button" className="btn ghost sm" onClick={onClose}>✕</button></div>
        {error && <div className="banner bad">{error}</div>}
        <label className="field">Customer name<input required value={f.name ?? ""} onChange={set("name")} /></label>
        <div className="grid-2">
          <label className="field">Mobile<input inputMode="tel" value={f.phone ?? ""} onChange={set("phone")} /></label>
          <label className="field">Email<input type="email" value={f.email ?? ""} onChange={set("email")} /></label>
          <label className="field">From<input value={f.origin ?? ""} onChange={set("origin")} placeholder="COK" /></label>
          <label className="field">To<input value={f.destination ?? ""} onChange={set("destination")} placeholder="DXB" /></label>
          <label className="field">Travel date<input type="date" value={f.travelDate ?? ""} onChange={set("travelDate")} /></label>
          <label className="field">Booking status<select value={f.bookingStatus} onChange={set("bookingStatus")}>{BOOKING.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
          <label className="field">Follow-up status<select value={f.followUpStatus} onChange={set("followUpStatus")}>{FOLLOW.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
          <label className="field">Follow-up date<input type="date" value={f.followUpAt ?? ""} onChange={set("followUpAt")} /></label>
        </div>
        <div>
          <div className="row between"><b className="small">Passengers</b><button type="button" className="btn ghost sm" onClick={() => setPax([...pax, { type: "ADT", firstName: "", lastName: "" }])}>+ Add</button></div>
          {pax.map((p, i) => (
            <div key={i} className="row" style={{ marginTop: 8 }}>
              <select style={{ width: 90 }} value={p.type} onChange={(e) => setP(i, "type", e.target.value)}><option value="ADT">Adult</option><option value="CHD">Child</option><option value="INF">Infant</option></select>
              <input className="grow" placeholder="First name" value={p.firstName} onChange={(e) => setP(i, "firstName", e.target.value)} />
              <input className="grow" placeholder="Last name" value={p.lastName} onChange={(e) => setP(i, "lastName", e.target.value)} />
              <input style={{ width: 150 }} type="date" value={p.dob ?? ""} onChange={(e) => setP(i, "dob", e.target.value)} />
              <button type="button" className="btn danger sm" onClick={() => setPax(pax.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
        </div>
        <label className="field">Notes<textarea value={f.notes ?? ""} onChange={set("notes")} /></label>
        <div className="row between">
          <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {c.id && <button type="button" className="btn danger sm" onClick={remove}>Delete</button>}
        </div>
      </form>
    </div>
  );
}
