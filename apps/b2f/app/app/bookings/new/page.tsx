"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../../../lib/api";

type Pax = { type: "ADT" | "CHD" | "INF"; title: string; firstName: string; lastName: string; dob: string; passport: string };
type Customer = { id: string; name: string; phone: string | null; email: string | null; origin: string | null; destination: string | null; travelDate: string | null; passengers: Pax[] | null };
const blankPax = (type: Pax["type"] = "ADT"): Pax => ({ type, title: type === "ADT" ? "MR" : "MSTR", firstName: "", lastName: "", dob: "", passport: "" });
const today = () => new Date().toISOString().slice(0, 10);

export default function NewBookingPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [f, setF] = useState({ customerId: "", customerName: "", customerPhone: "", customerEmail: "", tripType: "ONE_WAY", origin: "", destination: "",
    departDate: "", returnDate: "", adults: 1, children: 0, infants: 0, cabin: "ECONOMY", preferredAirline: "", notes: "" });
  const [pax, setPax] = useState<Pax[]>([blankPax()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ id: string; requestCode: string } | null>(null);
  useEffect(() => {
    api<{ customers: Customer[] }>("/api/b2f/customers").then((r) => {
      setCustomers(r.customers);
      const cid = new URLSearchParams(window.location.search).get("customer");
      const c = r.customers.find((x) => x.id === cid);
      if (c) pick(c);
    }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function pick(c: Customer | undefined) {
    if (!c) { setF((v) => ({ ...v, customerId: "" })); return; }
    setF((v) => ({ ...v, customerId: c.id, customerName: c.name, customerPhone: c.phone ?? "", customerEmail: c.email ?? "",
      origin: c.origin ?? v.origin, destination: c.destination ?? v.destination, departDate: c.travelDate && c.travelDate >= today() ? c.travelDate : v.departDate }));
    if (c.passengers?.length) setPax(c.passengers.map((p) => ({ ...blankPax(p.type), ...p, title: p.title ?? "", dob: p.dob ?? "", passport: p.passport ?? "" })));
  }
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: ["adults", "children", "infants"].includes(k) ? Number(e.target.value) : e.target.value });
  const setP = (i: number, k: keyof Pax, v: string) => setPax(pax.map((p, j) => (j === i ? { ...p, [k]: v } : p)));

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(""); setBusy(true);
    try {
      const r = await api<{ id: string; requestCode: string }>("/api/b2f/bookings", { json: { ...f, passengers: pax.filter((p) => p.firstName || p.lastName) } });
      setDone(r); window.scrollTo(0, 0);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  if (done) return (
    <div className="card pad-lg center" style={{ maxWidth: 520, margin: "0 auto" }}>
      <div style={{ fontSize: 40 }}>✅</div>
      <h1>Request {done.requestCode} sent</h1>
      <p className="muted">The ZAMRA ticketing desk will check fares and send you a quote. You will be notified on WhatsApp and in the bell.</p>
      <div className="row" style={{ justifyContent: "center" }}><Link className="btn" href={`/app/bookings/${done.id}`}>Track this request</Link><button className="btn ghost" onClick={() => location.reload()}>New request</button></div>
    </div>
  );

  return (
    <>
      <Link href="/app/bookings" className="small">← Booking Requests</Link>
      <div className="page-head" style={{ marginTop: 6 }}><div><h1>New booking request</h1><p>Mode 1 — central ZAMRA booking.</p></div></div>
      <form className="form" onSubmit={submit}>
        {error && <div className="banner bad">{error}</div>}
        <div className="card form">
          <h2>Customer</h2>
          {customers.length > 0 && <label className="field">Choose from My Customers<select value={f.customerId} onChange={(e) => pick(customers.find((c) => c.id === e.target.value))}>
            <option value="">— New customer —</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ""}</option>)}</select></label>}
          <div className="grid-3">
            <label className="field">Customer name<input required value={f.customerName} onChange={set("customerName")} /></label>
            <label className="field">Mobile<input inputMode="tel" value={f.customerPhone} onChange={set("customerPhone")} /></label>
            <label className="field">Email<input type="email" value={f.customerEmail} onChange={set("customerEmail")} /></label>
          </div>
        </div>
        <div className="card form">
          <h2>Journey</h2>
          <div className="tabs">{[["ONE_WAY", "One way"], ["ROUND_TRIP", "Round trip"], ["MULTI_CITY", "Multi-city"]].map(([k, l]) =>
            <button type="button" key={k} className={`tab ${f.tripType === k ? "on" : ""}`} onClick={() => setF({ ...f, tripType: k })}>{l}</button>)}</div>
          <div className="grid-2">
            <label className="field">From (city or airport code)<input required value={f.origin} onChange={set("origin")} placeholder="COK" /></label>
            <label className="field">To<input required value={f.destination} onChange={set("destination")} placeholder="DXB" /></label>
            <label className="field">Travel date<input required type="date" min={today()} value={f.departDate} onChange={set("departDate")} /></label>
            {f.tripType === "ROUND_TRIP" && <label className="field">Return date<input required type="date" min={f.departDate || today()} value={f.returnDate} onChange={set("returnDate")} /></label>}
          </div>
          {f.tripType === "MULTI_CITY" && <p className="tiny muted">For multi-city, write the other sectors and dates in Notes.</p>}
          <div className="grid-4">
            <label className="field">Adults<select value={f.adults} onChange={set("adults")}>{[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n}>{n}</option>)}</select></label>
            <label className="field">Children (2–11)<select value={f.children} onChange={set("children")}>{[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></label>
            <label className="field">Infants (&lt;2)<select value={f.infants} onChange={set("infants")}>{[0, 1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}</select></label>
            <label className="field">Class<select value={f.cabin} onChange={set("cabin")}><option value="ECONOMY">Economy</option><option value="PREMIUM_ECONOMY">Premium economy</option><option value="BUSINESS">Business</option><option value="FIRST">First</option></select></label>
          </div>
          <label className="field">Preferred airline (optional)<input value={f.preferredAirline} onChange={set("preferredAirline")} /></label>
        </div>
        <div className="card form">
          <div className="row between"><h2 style={{ margin: 0 }}>Passenger details</h2><span className="tiny muted">As on passport / ID</span></div>
          {pax.map((p, i) => (
            <div key={i} className="grid-3" style={{ paddingBottom: 12, borderBottom: "1px solid var(--line)" }}>
              <label className="field">Type<select value={p.type} onChange={(e) => setP(i, "type", e.target.value)}><option value="ADT">Adult</option><option value="CHD">Child</option><option value="INF">Infant</option></select></label>
              <label className="field">Title<select value={p.title} onChange={(e) => setP(i, "title", e.target.value)}>{["MR", "MRS", "MS", "MSTR", "MISS"].map((t) => <option key={t}>{t}</option>)}</select></label>
              <label className="field">First name<input value={p.firstName} onChange={(e) => setP(i, "firstName", e.target.value)} /></label>
              <label className="field">Last name<input value={p.lastName} onChange={(e) => setP(i, "lastName", e.target.value)} /></label>
              <label className="field">Date of birth<input type="date" value={p.dob} onChange={(e) => setP(i, "dob", e.target.value)} /></label>
              <label className="field">Passport no. (international)<input value={p.passport} onChange={(e) => setP(i, "passport", e.target.value)} /></label>
              {pax.length > 1 && <button type="button" className="btn danger sm" onClick={() => setPax(pax.filter((_, j) => j !== i))}>Remove</button>}
            </div>
          ))}
          {pax.length < 9 && <button type="button" className="btn ghost sm" onClick={() => setPax([...pax, blankPax()])}>+ Add passenger</button>}
        </div>
        <div className="card form">
          <label className="field">Notes for the ticketing desk<textarea value={f.notes} onChange={set("notes")} placeholder="Budget, timing, baggage, meal, other sectors…" /></label>
          <button className="btn accent" disabled={busy}>{busy ? "Sending…" : "Send booking request"}</button>
        </div>
      </form>
    </>
  );
}
