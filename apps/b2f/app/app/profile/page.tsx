"use client";
import { useEffect, useState } from "react";
import { api, fmtDate } from "../../../lib/api";
import { Stars, useMe } from "../../../components/Shell";

export default function ProfilePage() {
  const { me, reload } = useMe();
  const [f, setF] = useState({ name: "", email: "", city: "", state: "", experience: "" });
  const [pw, setPw] = useState({ current: "", password: "" });
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [pwMsg, setPwMsg] = useState<{ ok?: string; err?: string }>({});
  useEffect(() => {
    if (me) setF({ name: me.profile.name, email: me.profile.email ?? "", city: me.profile.city ?? "", state: me.profile.state ?? "", experience: me.profile.experience ?? "" });
  }, [me]);
  if (!me) return <p className="muted">Loading…</p>;
  const p = me.profile;
  async function save(e: React.FormEvent) {
    e.preventDefault(); setMsg({});
    try { await api("/api/b2f/me", { method: "PATCH", json: f }); setMsg({ ok: "Profile saved." }); reload(); } catch (err) { setMsg({ err: (err as Error).message }); }
  }
  async function changePw(e: React.FormEvent) {
    e.preventDefault(); setPwMsg({});
    try { await api("/api/b2f/me/password", { json: pw }); setPwMsg({ ok: "Password changed." }); setPw({ current: "", password: "" }); } catch (err) { setPwMsg({ err: (err as Error).message }); }
  }
  async function copyId() { try { await navigator.clipboard.writeText(p.freelancerId); setMsg({ ok: "Freelancer ID copied." }); } catch {} }
  return (
    <>
      <div className="page-head"><div><h1>My Profile</h1><p>Your details and Freelancer ID.</p></div></div>
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div className="stack">
          <div className="id-card">
            <div className="tiny" style={{ opacity: .8, letterSpacing: ".1em" }}>ZAMRA B2F · FREELANCER ID</div>
            <div className="code" style={{ margin: "6px 0" }}>{p.freelancerId}</div>
            <div style={{ fontWeight: 700, fontSize: 17 }}>{p.name}</div>
            <div className="small" style={{ opacity: .85 }}>{p.phone}{p.city ? ` · ${p.city}` : ""}</div>
            <div className="row" style={{ marginTop: 12, position: "relative", zIndex: 1 }}>
              <span className="badge gold"><Stars level={p.starLevel} /> {p.starLabel}</span>
              <span className="badge">{p.bookingMode === "DIRECT_APPROVED" ? "Direct booking" : "Central booking"}</span>
            </div>
            <div className="tiny" style={{ marginTop: 10, opacity: .7 }}>Member since {fmtDate(p.joinedAt)}</div>
          </div>
          <button className="btn ghost sm" onClick={copyId}>Copy Freelancer ID</button>
          {me.mentor && <div className="card"><h3>My mentor</h3><b>{me.mentor.name}</b>{me.mentor.expertise && <div className="small muted">{me.mentor.expertise}</div>}
            <div className="row" style={{ marginTop: 8 }}>{me.mentor.phone && <a className="btn sm" href={`https://wa.me/${me.mentor.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>}{me.mentor.email && <a className="btn ghost sm" href={`mailto:${me.mentor.email}`}>Email</a>}</div></div>}
        </div>
        <div className="stack">
          <form className="card form" onSubmit={save}>
            <h2>Details</h2>
            {msg.ok && <div className="banner ok">{msg.ok}</div>}{msg.err && <div className="banner bad">{msg.err}</div>}
            <label className="field">Full name<input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label className="field">Mobile (WhatsApp)<input value={p.phone} disabled /><span className="tiny muted">To change your mobile number, contact ZAMRA B2F.</span></label>
            <label className="field">Email<input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <div className="grid-2">
              <label className="field">City<input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></label>
              <label className="field">State<input value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} /></label>
            </div>
            <label className="field">Experience<input value={f.experience} onChange={(e) => setF({ ...f, experience: e.target.value })} /></label>
            <button className="btn">Save</button>
          </form>
          <form className="card form" onSubmit={changePw}>
            <h2>Change password</h2>
            {pwMsg.ok && <div className="banner ok">{pwMsg.ok}</div>}{pwMsg.err && <div className="banner bad">{pwMsg.err}</div>}
            <label className="field">Current password<input type="password" required autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
            <label className="field">New password<input type="password" required minLength={8} autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} /></label>
            <button className="btn ghost">Change password</button>
          </form>
        </div>
      </div>
    </>
  );
}
