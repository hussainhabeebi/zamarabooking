"use client";
import { useEffect, useState, type FormEvent } from "react";
import { PasswordInput } from "../PasswordInput";

const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";

// Simple sign-up, same look as the sign-in page: name, email, password. The mobile number is
// asked for at checkout, so it isn't needed here (the API keeps it optional).
export default function SignupPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) { setError("Password must be at least 8 characters."); return; }
    setLoading(true); setError("");
    try {
      const res = await fetch(`${API}/api/auth/customer/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-tenant-slug": "zamra" },
        body: JSON.stringify({ name: name.trim(), email: email.trim(), password }),
      });
      const data = await res.json().catch(() => ({})) as { token?: string; expiresIn?: number; error?: string };
      if (!res.ok || !data.token) throw new Error(data.error ?? "Could not create your account. Please try again.");
      document.cookie = `zamra_token=${data.token}; Path=/; SameSite=Lax; Secure; Max-Age=${data.expiresIn ?? 86400}`;
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(next && next.startsWith("/") && !next.startsWith("//") ? next : "/account");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your account. Please try again.");
      setLoading(false);
    }
  }

  // Keep ?next= when switching to sign-in (read after load, so server and browser render the same).
  const [signInHref, setSignInHref] = useState("/login");
  useEffect(() => {
    const next = new URLSearchParams(window.location.search).get("next");
    if (next) setSignInHref(`/login?next=${encodeURIComponent(next)}`);
  }, []);

  return (
    <div className="wa-desktop-fallback">
      <div className="wa-desktop-card">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="ZamraBooking" className="login-brand-logo" width="68" height="68" />
        <h1 className="login-title">Create account</h1>
        <p className="login-intro">Book faster and see all your trips in one place.</p>
        <form onSubmit={submit} className="login-form">
          {error && <div role="alert" style={{ background: "#FEE2E2", color: "#991B1B", padding: "10px 14px", borderRadius: 8, fontSize: 13 }}>{error}</div>}
          <label className="login-field">Full name
            <input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
          <label className="login-field">Email address
            <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </label>
          <label className="login-field">Password
            <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" placeholder="At least 8 characters" minLength={8} />
          </label>
          <button type="submit" disabled={loading} className="login-submit">
            {loading ? "Creating account…" : "Create account"}
          </button>
        </form>
        <p className="login-signup-prompt">
          Already have an account? <a href={signInHref}>Sign in</a>
        </p>
      </div>
    </div>
  );
}
