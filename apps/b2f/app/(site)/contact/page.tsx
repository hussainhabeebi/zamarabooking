"use client";
import { useState } from "react";
import { api } from "../../../lib/api";
import { useSite, waLink } from "../../../lib/site";

export default function ContactPage() {
  const { site } = useSite();
  const s = site?.settings;
  const [f, setF] = useState({ name: "", phone: "", email: "", message: "" });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try { await api("/api/b2f/public/contact", { json: f, auth: false }); setDone(true); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <section className="section">
      <div className="wrap grid-2" style={{ alignItems: "start" }}>
        <div>
          <div className="eyebrow">Contact</div>
          <h1 style={{ fontSize: 32 }}>Contact Us</h1>
          <p className="muted">Questions about courses, payments or the freelancer programme? Write to us or reach us on WhatsApp.</p>
          <div className="card stack">
            {s?.whatsapp && <div><div className="tiny muted">WhatsApp</div><a className="btn" style={{ background: "#25D366" }} href={waLink(s.whatsapp)} target="_blank" rel="noreferrer">💬 Chat on WhatsApp</a></div>}
            {s?.phone && <div><div className="tiny muted">Phone</div><a href={`tel:${s.phone}`}><b>{s.phone}</b></a></div>}
            {s?.email && <div><div className="tiny muted">Email</div><a href={`mailto:${s.email}`}><b>{s.email}</b></a></div>}
            {s?.address && <div><div className="tiny muted">Office</div><div style={{ whiteSpace: "pre-line" }}>{s.address}</div></div>}
            {!s?.whatsapp && !s?.phone && !s?.email && <div className="muted small">Send us a message with the form.</div>}
          </div>
        </div>
        <div className="card pad-lg">
          {done ? <div className="banner ok">Thank you! Our team will contact you soon.</div> : (
            <form className="form" onSubmit={submit}>
              <h2>Send a message</h2>
              {error && <div className="banner bad">{error}</div>}
              <label className="field">Your name<input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
              <label className="field">Mobile (WhatsApp)<input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
              <label className="field">Email<input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
              <label className="field">Message<textarea value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
              <button className="btn" disabled={busy}>{busy ? "Sending…" : "Send message"}</button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
