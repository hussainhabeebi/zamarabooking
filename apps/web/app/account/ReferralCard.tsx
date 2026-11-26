"use client";

// Invite friends: personal code and link, share on WhatsApp, and how many friends joined / booked.
import { useEffect, useState } from "react";
import { apiCall } from "../lib/customer-api";

interface Referral {
  code: string; link: string; reward: number;
  stats: { joined: number; rewarded: number; earned: number; clicks?: number; booked?: number };
  referredBy: { code: string; rewarded: boolean } | null;
}

export default function ReferralCard() {
  const [r, setR] = useState<Referral | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { apiCall<Referral>("/api/profile/wallet/referral").then(setR).catch(() => {}); }, []);
  if (!r) return null;

  const text = `ZamraBooking-ൽ വിമാന ടിക്കറ്റ് ബുക്ക് ചെയ്യൂ ✈️ എന്റെ ലിങ്ക് വഴി ചേർന്നാൽ നിങ്ങളുടെ ആദ്യ ബുക്കിംഗിൽ ₹${r.reward} ലഭിക്കും.\nBook flights on ZamraBooking — join with my link and get ₹${r.reward} on your first booking: ${r.link}`;
  const copy = async () => { try { await navigator.clipboard.writeText(r.link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {} };

  return (
    <section style={card}>
      <h2 style={{ margin: "0 0 6px", fontSize: 16, fontWeight: 800 }}>Invite friends & family</h2>
      <p style={{ margin: "0 0 12px", color: "#64748b", fontSize: 13 }}>
        You both get ₹{r.reward} travel credit when your friend&apos;s first booking is confirmed.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <span style={{ fontSize: 13, color: "#475569" }}>Your code</span>
        <strong style={{ fontSize: 18, letterSpacing: ".08em", background: "#f1f5f9", borderRadius: 8, padding: "4px 10px" }}>{r.code}</strong>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input readOnly value={r.link} aria-label="Your referral link" onFocus={(e) => e.currentTarget.select()}
          style={{ flex: "1 1 220px", minWidth: 0, padding: "10px 12px", border: "1.5px solid #e2e8f0", borderRadius: 10, fontSize: 14 }} />
        <button type="button" onClick={copy} style={btn2}>{copied ? "Copied ✓" : "Copy link"}</button>
        <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" style={{ ...btn, background: "#25D366" }}>Share on WhatsApp</a>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, fontSize: 12, color: "#64748b" }}>
        <Stat n={r.stats.clicks ?? 0} label="link opens" />
        <Stat n={r.stats.joined} label="friends joined" />
        <Stat n={r.stats.booked ?? r.stats.rewarded} label="friends booked" />
      </div>
      {r.stats.earned > 0 && <p style={{ margin: "10px 0 0", fontSize: 13, color: "#166534" }}>You&apos;ve earned ₹{r.stats.earned}.</p>}
    </section>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return <div style={{ background: "#f8fafc", borderRadius: 10, padding: "8px 10px" }}><b style={{ display: "block", fontSize: 18, color: "#0f172a" }}>{n}</b>{label}</div>;
}

const card: React.CSSProperties = { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, padding: 16, marginTop: 12 };
const btn: React.CSSProperties = { display: "inline-block", background: "#0D4B96", color: "#fff", borderRadius: 10, padding: "10px 14px", fontWeight: 800, fontSize: 14, textDecoration: "none", border: 0, cursor: "pointer" };
const btn2: React.CSSProperties = { ...btn, background: "#fff", color: "#0f172a", border: "1.5px solid #e2e8f0" };
