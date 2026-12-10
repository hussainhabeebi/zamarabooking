"use client";
import Link from "next/link";
import { useState } from "react";
import { api, setToken } from "../../../lib/api";

export default function LoginPage() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await api<{ token: string }>("/api/b2f/auth/login", { json: { login, password }, auth: false });
      setToken(r.token);
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(next && next.startsWith("/app") ? next : "/app");
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <div className="auth-wrap">
      <div className="card pad-lg auth-card">
        <h1>Freelancer login</h1>
        <p className="muted small">New here? <Link href="/register">Register as a freelancer</Link></p>
        <form className="form" onSubmit={submit} style={{ marginTop: 10 }}>
          {error && <div className="banner bad">{error}</div>}
          <label className="field">Mobile number, email or Freelancer ID<input required autoComplete="username" placeholder="98xxxxxxxx or ZB2F1001" value={login} onChange={(e) => setLogin(e.target.value)} /></label>
          <label className="field">Password<input required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="btn" disabled={busy}>{busy ? "Signing in…" : "Login"}</button>
          <Link href="/forgot-password" className="small center">Forgot password?</Link>
        </form>
      </div>
    </div>
  );
}
