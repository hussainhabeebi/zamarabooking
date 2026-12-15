"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../lib/api";

export default function ForgotPasswordPage() {
  const [step, setStep] = useState<"ask" | "reset" | "done">("ask");
  const [login, setLogin] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  async function ask(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try { const r = await api<{ message: string }>("/api/b2f/auth/forgot", { json: { login }, auth: false }); setInfo(r.message); setStep("reset"); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  async function reset(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try { await api("/api/b2f/auth/reset", { json: { login, code, password }, auth: false }); setStep("done"); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="auth-wrap">
      <div className="card pad-lg auth-card">
        <h1>Reset your password</h1>
        {error && <div className="banner bad">{error}</div>}
        {step === "ask" && (
          <form className="form" onSubmit={ask}>
            <p className="muted small">We will send a 6-digit code to your WhatsApp and email.</p>
            <label className="field">Mobile number or email<input required value={login} onChange={(e) => setLogin(e.target.value)} /></label>
            <button className="btn" disabled={busy}>{busy ? "Sending…" : "Send code"}</button>
          </form>
        )}
        {step === "reset" && (
          <form className="form" onSubmit={reset}>
            <div className="banner info">{info}</div>
            <label className="field">6-digit code<input required inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>
            <label className="field">New password<input required type="password" minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <button className="btn" disabled={busy}>{busy ? "Saving…" : "Set new password"}</button>
          </form>
        )}
        {step === "done" && <><div className="banner ok">Your password has been changed.</div><Link className="btn block" href="/login">Login</Link></>}
        <p className="small center" style={{ marginTop: 14 }}><Link href="/login">Back to login</Link></p>
      </div>
    </div>
  );
}
