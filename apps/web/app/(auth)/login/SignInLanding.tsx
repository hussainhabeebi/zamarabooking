"use client";
// Sign-in first (docs/customer-otp-login.md): colourful landing with feature tiles. SIGN_IN_METHOD "mobile":
// name + mobile number only (visitor record, no account, entry cookie); "otp": mobile number + one-time code by
// SMS or WhatsApp (account; the device stays signed in for a year). /login?new=1&otp=1 previews the code sign-in. No site header here (hidden by the .zb-signin rule below). The device remembers
// the name and number for next time.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ENTRY_COOKIE, safeNext, SESSION_COOKIE, SESSION_DAYS } from "../../lib/login-gate";
import { SIGN_IN_METHOD } from "../../lib/features";
import GoogleButton from "./GoogleButton";

const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";
const REMEMBER_KEY = "zb_signin";
const COUNTRIES = [
  { code: "+91", label: "🇮🇳 +91" }, { code: "+971", label: "🇦🇪 +971" }, { code: "+966", label: "🇸🇦 +966" },
  { code: "+974", label: "🇶🇦 +974" }, { code: "+968", label: "🇴🇲 +968" }, { code: "+965", label: "🇰🇼 +965" },
  { code: "+973", label: "🇧🇭 +973" },
];
const TILES = [
  { icon: "✈️", title: "Search flights", text: "Best fares to the Gulf & beyond", href: "/#flight-search", tone: "t1" },
  { icon: "🧳", title: "My Trips", text: "Tickets, PNR & changes", href: "/trips", tone: "t2" },
  { icon: "👥", title: "Group fares", text: "Special seats at fixed prices", href: "/group-fares", tone: "t3" },
  { icon: "🔔", title: "Fare alerts", text: "We tell you when it drops", href: "/#flight-search", tone: "t4" },
  { icon: "🎒", title: "Baggage check", text: "Know your allowance", href: "/travel-check", tone: "t5" },
  { icon: "💬", title: "WhatsApp help", text: "Real people, quick answers", href: "/contact", tone: "t6" },
];

type Remembered = { name?: string; country?: string; mobile?: string };
const readRemembered = (): Remembered => { try { return JSON.parse(localStorage.getItem(REMEMBER_KEY) ?? "{}"); } catch { return {}; } };

export default function SignInLanding({ emailForm }: { emailForm: React.ReactNode }) {
  const [next, setNext] = useState("/");
  const [goingTo, setGoingTo] = useState("");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [name, setName] = useState("");
  const [askName, setAskName] = useState(true);
  const [country, setCountry] = useState("+91");
  const [mobile, setMobile] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wait, setWait] = useState(0);
  const [useEmail, setUseEmail] = useState(false);
  const [method, setMethod] = useState<"mobile" | "otp">(SIGN_IN_METHOD);
  const [channel, setChannel] = useState<"sms" | "whatsapp">("whatsapp");
  const mobileRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setNext(safeNext(q.get("next")));
    if (q.get("email") === "1") setUseEmail(true);   // "Sign in with email" links from My Trips / Account
    if (q.get("otp") === "1") setMethod("otp");      // test the code sign-in before switching it on
    const r = readRemembered();
    if (r.name) { setName(r.name); setAskName(false); }
    if (r.country) setCountry(r.country);
    if (r.mobile) setMobile(r.mobile);
  }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => { if (step === "code") codeRef.current?.focus(); }, [step]);

  const phone = `${country}${mobile.replace(/\D/g, "")}`;

  function pickTile(href: string, title: string) {
    setNext(safeNext(href)); setGoingTo(title);
    mobileRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => mobileRef.current?.focus(), 350);
  }

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setError("");
    if (askName && name.trim().length < 2) { setError("Please enter your name."); return; }
    if (mobile.replace(/\D/g, "").length < 7) { setError("Enter your mobile number."); return; }
    setBusy(true);
    try {
      const res = await fetch(`${API}/api/auth/customer/otp/request`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-tenant-slug": "zamra" }, body: JSON.stringify({ phone }),
      });
      const d = await res.json().catch(() => ({})) as { error?: string; resendAfter?: number; retryAfter?: number; channel?: "sms" | "whatsapp" };
      if (!res.ok) { setError(d.error ?? "Couldn't send the code. Please try again."); if (d.retryAfter) setWait(d.retryAfter); return; }
      setChannel(d.channel === "sms" ? "sms" : "whatsapp");
      setStep("code"); setCode(""); setWait(d.resendAfter ?? 30);
    } catch {
      setError("Connection error. Please try again.");
    } finally { setBusy(false); }
  }

  // SIGN_IN_METHOD "mobile": name + mobile number only, no code. Records the visitor (no account);
  // a 30-day cookie lets them through the sign-in gate.
  async function enter(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (name.trim().length < 2) { setAskName(true); setError("Please enter your name."); return; }
    if (mobile.replace(/\D/g, "").length < 7) { setError("Enter your mobile number."); return; }
    setBusy(true);
    try {
      const res = await fetch(`${API}/api/auth/customer/enter`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-tenant-slug": "zamra" },
        body: JSON.stringify({ name: name.trim(), phone }),
      });
      const d = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; name?: string };
      if (!res.ok || !d.ok) { setError(d.error ?? "Couldn't continue. Please try again."); return; }
      document.cookie = `${ENTRY_COOKIE}=1; Path=/; SameSite=Lax; Secure; Max-Age=${SESSION_DAYS * 86400}`;
      try { localStorage.setItem(REMEMBER_KEY, JSON.stringify({ name: d.name || name.trim(), country, mobile: mobile.replace(/\D/g, "") })); } catch {}
      window.location.assign(next);
    } catch {
      setError("Connection error. Please try again.");
    } finally { setBusy(false); }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (!/^\d{6}$/.test(code)) { setError("Enter the 6-digit code."); return; }
    setBusy(true);
    try {
      const res = await fetch(`${API}/api/auth/customer/otp/verify`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-tenant-slug": "zamra" },
        body: JSON.stringify({ phone, code, ...(name.trim() ? { name: name.trim() } : {}) }),
      });
      const d = await res.json().catch(() => ({})) as { token?: string; expiresIn?: number; error?: string; needName?: boolean; customer?: { name?: string | null } };
      if (d.needName) { setAskName(true); setStep("phone"); setError("Please enter your name, then confirm the code."); return; }
      if (!res.ok || !d.token) { setError(d.error ?? "Couldn't sign you in. Please try again."); return; }
      document.cookie = `${SESSION_COOKIE}=${d.token}; Path=/; SameSite=Lax; Secure; Max-Age=${d.expiresIn ?? SESSION_DAYS * 86400}`;
      try { localStorage.setItem(REMEMBER_KEY, JSON.stringify({ name: d.customer?.name || name.trim(), country, mobile: mobile.replace(/\D/g, "") })); } catch {}
      window.location.assign(next);
    } catch {
      setError("Connection error. Please try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="zb-signin">
      <style>{css}</style>
      <div className="zb-bg" aria-hidden="true" />
      <main className="zb-wrap">
        <div className="zb-head">
          <a href="/" className="zb-home" aria-label="ZamraBooking home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="" className="zb-logo" width="64" height="64" />
          </a>
          <h1>Your next journey<br /><span>starts here</span></h1>
          <p className="zb-lead">Flights from Kerala to the Gulf and around the world — great fares, real support.</p>
          <a href="/" className="zb-browse">← Back to flight search</a>
        </div>
        <div className="zb-tiles" role="list" aria-label="What you can do">
          {TILES.map((t) => (
            <button key={t.title} type="button" role="listitem" className={`zb-tile ${t.tone}`} onClick={() => pickTile(t.href, t.title)}>
              <span className="zb-ti" aria-hidden="true">{t.icon}</span>
              <b>{t.title}</b>
              <small>{t.text}</small>
            </button>
          ))}
        </div>

        <section className="zb-card" aria-label="Sign in">
          <h2>{step === "code" ? "Enter your code" : askName ? "Welcome to ZamraBooking" : `Welcome back${name ? `, ${name.split(" ")[0]}` : ""}`}</h2>
          <p className="zb-sub">
            {useEmail ? "Sign in with the email and password of your account." : step === "code" ? <>We sent a 6-digit code {channel === "sms" ? "by SMS" : "on WhatsApp"} to <b>{country} {mobile}</b>.</> : method === "mobile" ? "Enter your name and mobile number to search and book." : "Sign in with Google or your mobile number."}
          </p>
          {goingTo && step === "phone" && <p className="zb-going">Sign in to continue to <b>{goingTo}</b></p>}
          {error && <p className="zb-err" role="alert">{error}</p>}

          {useEmail ? (
            <>
              {emailForm}
              <button type="button" className="zb-link" onClick={() => setUseEmail(false)}>← Sign in with mobile number</button>
            </>
          ) : step === "phone" ? (
            <>
            <GoogleButton next={next} />
            <form onSubmit={method === "mobile" ? enter : sendCode} className="zb-form">
              {askName && (
                <label>Your name
                  <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="As on your ID" />
                </label>
              )}
              <label>Mobile number
                <span className="zb-phone">
                  <select aria-label="Country code" value={country} onChange={(e) => setCountry(e.target.value)}>
                    {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                  </select>
                  <input ref={mobileRef} type="tel" inputMode="numeric" autoComplete="tel-national" value={mobile}
                    onChange={(e) => setMobile(e.target.value.replace(/[^\d ]/g, "").slice(0, 15))} placeholder="98765 43210" />
                </span>
              </label>
              {!askName && <button type="button" className="zb-link small" onClick={() => setAskName(true)}>Not {name.split(" ")[0]}? Use another name</button>}
              {method === "mobile" ? (
                <>
                  <button type="submit" className="zb-btn" disabled={busy}>{busy ? "Please wait…" : "Continue"}</button>
                  <small className="zb-note">We keep your name and number to help with your searches and bookings. By continuing you agree to our <a href="/terms">Terms</a> and <a href="/privacy">Privacy policy</a>.</small>
                </>
              ) : (
                <>
                  <button type="submit" className="zb-btn" disabled={busy || wait > 0}>{busy ? "Sending…" : wait > 0 ? `Send code (${wait}s)` : "Send OTP"}</button>
                  <small className="zb-note">We&apos;ll send a one-time code on WhatsApp. You stay signed in on this device. By continuing you agree to our <a href="/terms">Terms</a> and <a href="/privacy">Privacy policy</a>.</small>
                </>
              )}
            </form>
            </>
          ) : (
            <form onSubmit={verify} className="zb-form">
              <label>6-digit code
                <input ref={codeRef} className="zb-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="••••••" />
              </label>
              <button type="submit" className="zb-btn" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Verify & continue"}</button>
              <div className="zb-row">
                <button type="button" className="zb-link small" onClick={() => { setStep("phone"); setError(""); }}>Change number</button>
                <button type="button" className="zb-link small" disabled={busy || wait > 0} onClick={() => void sendCode()}>{wait > 0 ? `Resend code in ${wait}s` : "Resend code"}</button>
              </div>
            </form>
          )}

          {/* Code sign-in is the only option on this page (client's choice, Dec 2026); ?email=1 still opens the email form. */}
          {!useEmail && method === "mobile" && <button type="button" className="zb-link email" onClick={() => setUseEmail(true)}>Have an account? Sign in with email</button>}
        </section>
      </main>
    </div>
  );
}

const css = `
body:has(.zb-signin) .zamra-header{display:none}
body:has(.zb-signin){padding-top:0!important}
body:has(.zb-signin) .site-footer.zamra-footer{margin-top:0!important}
.zb-signin{position:relative;min-height:100dvh;overflow:hidden;color:#fff;font-family:var(--font-body)}
.zb-bg{position:absolute;inset:0;z-index:0;background:
  radial-gradient(900px 500px at 85% -10%, rgba(255,183,77,.55), transparent 60%),
  radial-gradient(700px 500px at -10% 110%, rgba(38,198,218,.55), transparent 60%),
  linear-gradient(135deg,#0A3A75 0%,#0D4B96 40%,#1E88D9 75%,#22B8CF 100%)}
.zb-bg::after{content:"";position:absolute;inset:0;background:url(/hero/airplane-wing-clouds.webp) center/cover no-repeat;opacity:.18;mix-blend-mode:screen}
.zb-wrap{position:relative;z-index:1;max-width:1180px;margin:0 auto;padding:40px 20px 48px;display:grid;grid-template-columns:1.15fr .85fr;grid-template-areas:"head card" "tiles card";column-gap:40px;row-gap:22px;align-content:center;align-items:center;min-height:100dvh;box-sizing:border-box}
.zb-head{grid-area:head;align-self:end}.zb-tiles{grid-area:tiles;align-self:start}.zb-card{grid-area:card}
.zb-google{display:flex;flex-direction:column;align-items:center;gap:10px;margin:4px 0 14px}.zb-google-btn{min-height:44px;display:flex;justify-content:center}
.zb-or{display:flex;align-items:center;gap:10px;width:100%;color:#64748b;font-size:13px}.zb-or::before,.zb-or::after{content:"";flex:1;height:1px;background:#e2e8f0}
.zb-home{display:inline-block;border-radius:16px}.zb-home:focus-visible,.zb-browse:focus-visible{outline:3px solid #FFD180;outline-offset:3px}
.zb-browse{display:inline-block;margin-top:12px;color:#fff;font-weight:700;font-size:14px;text-decoration:underline;text-underline-offset:3px}
.zb-logo{width:64px;height:64px;border-radius:16px;box-shadow:0 10px 24px rgba(0,0,0,.25);background:#fff}
.zb-head h1{margin:22px 0 10px;font-size:clamp(32px,4.6vw,54px);line-height:1.05;letter-spacing:-.03em;font-weight:800}
.zb-head h1 span{background:linear-gradient(90deg,#FFD180,#FFB74D,#FF8A65);-webkit-background-clip:text;background-clip:text;color:transparent}
.zb-lead{margin:0;max-width:520px;font-size:16px;line-height:1.55;color:#E3F2FD}
.zb-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.zb-tile{display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;padding:14px;border:1px solid rgba(255,255,255,.28);border-radius:16px;color:#fff;cursor:pointer;font:inherit;backdrop-filter:blur(6px);transition:transform .15s,box-shadow .15s}
.zb-tile:hover{transform:translateY(-2px);box-shadow:0 10px 22px rgba(0,0,0,.22)}
.zb-tile:focus-visible{outline:3px solid #FFD180;outline-offset:2px}
.zb-tile b{font-size:15px}.zb-tile small{font-size:12px;color:rgba(255,255,255,.88);line-height:1.35}
.zb-ti{font-size:24px;line-height:1;margin-bottom:4px}
.t1{background:linear-gradient(135deg,rgba(255,138,101,.85),rgba(255,87,34,.75))}
.t2{background:linear-gradient(135deg,rgba(77,182,172,.85),rgba(0,137,123,.75))}
.t3{background:linear-gradient(135deg,rgba(149,117,205,.85),rgba(94,53,177,.75))}
.t4{background:linear-gradient(135deg,rgba(255,202,40,.9),rgba(255,143,0,.8))}
.t5{background:linear-gradient(135deg,rgba(79,195,247,.85),rgba(2,136,209,.75))}
.t6{background:linear-gradient(135deg,rgba(102,187,106,.88),rgba(46,125,50,.78))}
.zb-card{background:#fff;color:#10233e;border-radius:22px;padding:30px 28px;box-shadow:0 24px 60px rgba(4,20,48,.35)}
.zb-card h2{margin:0;font-size:24px;letter-spacing:-.02em}
.zb-sub{margin:6px 0 18px;color:#5b6b82;font-size:14px;line-height:1.5}
.zb-going{margin:-8px 0 14px;padding:8px 12px;border-radius:10px;background:#EEF4FB;color:#0D4B96;font-size:13px}
.zb-err{margin:0 0 12px;padding:10px 12px;border-radius:10px;background:#FEE2E2;color:#991B1B;font-size:13px}
.zb-form{display:flex;flex-direction:column;gap:14px}
.zb-form label{display:flex;flex-direction:column;gap:7px;font-size:13px;font-weight:700;color:#243a55}
.zb-form input,.zb-form select{min-height:50px;padding:0 14px;border:1.5px solid #cad5e2;border-radius:12px;font:400 16px var(--font-body);color:#10233e;background:#fff;outline:0;box-sizing:border-box;width:100%}
.zb-form input:focus,.zb-form select:focus{border-color:#0D4B96;box-shadow:0 0 0 3px #DCE8F6}
.zb-phone{display:flex;gap:8px}.zb-phone select{width:auto;flex:0 0 auto;padding:0 8px}
.zb-code{text-align:center;letter-spacing:.5em;font-size:22px!important;font-weight:700!important}
.zb-btn{min-height:52px;border:0;border-radius:12px;background:linear-gradient(90deg,#0D4B96,#1E88D9);color:#fff;font:800 16px var(--font-body);cursor:pointer;box-shadow:0 8px 18px rgba(13,75,150,.3)}
.zb-btn:disabled{opacity:.6;cursor:default;box-shadow:none}
.zb-note{color:#64748b;font-size:12px;line-height:1.5}.zb-note a{color:#0D4B96}
.zb-row{display:flex;justify-content:space-between;gap:10px}
.zb-link{border:0;background:none;padding:6px 0;color:#0D4B96;font:700 14px var(--font-body);cursor:pointer;text-align:left}
.zb-link.small{font-size:13px}.zb-link:disabled{color:#94a3b8;cursor:default}
.zb-link.email{display:block;margin:16px auto 0;text-align:center;font-weight:600;color:#475569}
@media (max-width:900px){
  .zb-wrap{grid-template-columns:1fr;grid-template-areas:"head" "card" "tiles";row-gap:18px;padding:22px 16px 32px;align-content:start}
  .zb-head{text-align:center}.zb-logo{margin:0 auto}.zb-lead{margin:0 auto;font-size:15px}
  .zb-head h1{margin-top:12px;font-size:32px}
  .zb-card{padding:24px 20px}
  .zb-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (prefers-reduced-motion:reduce){.zb-tile{transition:none}}
`;
