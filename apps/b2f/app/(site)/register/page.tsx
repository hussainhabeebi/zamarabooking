"use client";
import Link from "next/link";
import { useState } from "react";
import { api, setToken } from "../../../lib/api";

export default function RegisterPage() {
  const [f, setF] = useState({ name: "", phone: "", email: "", city: "", state: "", experience: "", password: "" });
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ freelancerId: string; pending?: boolean } | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError("");
    if (!agree) { setError("Please accept the terms to continue."); return; }
    setBusy(true);
    try {
      const r = await api<{ freelancerId: string; token?: string; pending?: boolean }>("/api/b2f/auth/register", { json: f, auth: false });
      if (r.token) setToken(r.token);
      setDone(r);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  if (done) return (
    <div className="auth-wrap"><div className="card pad-lg auth-card center">
      <div style={{ fontSize: 44 }}>🎉</div>
      <h1>Welcome to ZAMRA B2F</h1>
      <p className="muted">Your Freelancer ID</p>
      <div className="id-card" style={{ margin: "8px 0 16px" }}><div className="code">{done.freelancerId}</div><div className="small">{f.name}</div></div>
      {done.pending ? <p className="muted">Your registration is waiting for approval. We will message you on WhatsApp once it is approved.</p> : (
        <>
          <p className="muted">We have sent your ID by WhatsApp{f.email ? " and email" : ""}. Next, choose your course.</p>
          <Link className="btn accent block" href="/app/courses">Choose my course</Link>
          <Link className="btn ghost block" href="/app" style={{ marginTop: 8 }}>Go to my dashboard</Link>
        </>
      )}
    </div></div>
  );

  return (
    <div className="auth-wrap">
      <div className="card pad-lg auth-card" style={{ maxWidth: 560 }}>
        <h1>Register as a freelancer</h1>
        <p className="muted small">Get your unique Freelancer ID instantly. Already registered? <Link href="/login">Login</Link></p>
        <form className="form" onSubmit={submit} style={{ marginTop: 10 }}>
          {error && <div className="banner bad">{error}</div>}
          <label className="field">Full name<input required autoComplete="name" value={f.name} onChange={set("name")} /></label>
          <div className="grid-2">
            <label className="field">Mobile (WhatsApp)<input required inputMode="tel" autoComplete="tel" placeholder="98xxxxxxxx" value={f.phone} onChange={set("phone")} /></label>
            <label className="field">Email<input type="email" autoComplete="email" value={f.email} onChange={set("email")} /></label>
            <label className="field">City<input autoComplete="address-level2" value={f.city} onChange={set("city")} /></label>
            <label className="field">State<input autoComplete="address-level1" value={f.state} onChange={set("state")} /></label>
          </div>
          <label className="field">Travel / ticketing experience
            <select value={f.experience} onChange={set("experience")}>
              <option value="">Select…</option><option>No experience — beginner</option><option>Less than 1 year</option><option>1–3 years</option><option>More than 3 years</option>
            </select>
          </label>
          <label className="field">Create a password<input required type="password" minLength={8} autoComplete="new-password" value={f.password} onChange={set("password")} /></label>
          <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree to be contacted by ZAMRA B2F on WhatsApp, phone and email.</label>
          <button className="btn accent" disabled={busy}>{busy ? "Creating your account…" : "Register"}</button>
        </form>
      </div>
    </div>
  );
}
