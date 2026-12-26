"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { STATUS_LABEL, STATUS_TONE, api, signOut } from "../lib/api";

export interface Profile {
  id: string; freelancerId: string; name: string; phone: string; email: string | null; city: string | null; state: string | null; experience: string | null;
  status: string; starLevel: string; starLabel: string; scores: Record<string, number>; overall: number; bookingMode: string; mentorId: string | null; joinedAt: string;
}
interface Me { profile: Profile; mentor: { name: string; phone: string | null; email: string | null; expertise: string | null } | null; unread: number }
const MeContext = createContext<{ me: Me | null; reload: () => void }>({ me: null, reload: () => {} });
export const useMe = () => useContext(MeContext);

const NAV = [
  { group: "Overview", items: [
    { href: "/app", label: "My Dashboard", icon: "🏠" },
    { href: "/app/profile", label: "My Profile & ID", icon: "🪪" },
  ] },
  { group: "Learn", items: [
    { href: "/app/courses", label: "My Courses", icon: "🎓" },
    { href: "/app/materials", label: "Study Materials", icon: "📚" },
  ] },
  { group: "Business", items: [
    { href: "/app/bookings", label: "Booking Requests", icon: "✈️" },
    { href: "/app/history", label: "Booking History", icon: "🧾" },
    { href: "/app/wallet", label: "My Wallet", icon: "💳" },
    { href: "/app/customers", label: "My Customers", icon: "🗂️" },
    { href: "/app/posters", label: "Fare & Marketing Posters", icon: "🖼️" },
    { href: "/app/ranking", label: "Star Ranking", icon: "⭐" },
  ] },
];
const ALL = NAV.flatMap((g) => g.items);
const BOTTOM = [
  { href: "/app", label: "Home", icon: "🏠" },
  { href: "/app/courses", label: "Courses", icon: "🎓" },
  { href: "/app/bookings", label: "Bookings", icon: "✈️" },
  { href: "/app/customers", label: "Customers", icon: "🗂️" },
];

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [more, setMore] = useState(false);
  const reload = useCallback(() => { api<Me>("/api/b2f/me").then(setMe).catch(() => {}); }, []);
  useEffect(() => { reload(); }, [reload, path]);
  useEffect(() => setMore(false), [path]);
  const on = (href: string) => (href === "/app" ? path === "/app" : path === href || path.startsWith(href + "/"));
  const current = [...ALL, { href: "/app/notifications", label: "Notifications" }].filter((n) => on(n.href)).sort((a, b) => b.href.length - a.href.length)[0];

  return (
    <MeContext.Provider value={{ me, reload }}>
      <div className="shell">
        <aside className="side">
          <Link href="/" className="side-brand"><img src="/logo.png" alt="" />ZAMRA B2F</Link>
          {me && <div className="side-id"><b>{me.profile.name}</b>{me.profile.freelancerId} · <span style={{ color: "#F5A524" }}>⭐ {me.profile.starLabel}</span></div>}
          {NAV.map((g) => (
            <div key={g.group}>
              <div className="side-group">{g.group}</div>
              {g.items.map((n) => <Link key={n.href} href={n.href} className={`nav ${on(n.href) ? "on" : ""}`}><span>{n.icon}</span>{n.label}</Link>)}
            </div>
          ))}
          <div style={{ marginTop: "auto", padding: 12 }}>
            <button className="btn ghost sm block" onClick={signOut}>Sign out</button>
          </div>
        </aside>
        <div className="main">
          <div className="topbar">
            <Link href="/app" className="brand" style={{ display: "flex" }}><img src="/logo.png" alt="" style={{ height: 26 }} /></Link>
            <div className="title">{current?.label ?? "ZAMRA B2F"}</div>
            <div className="spacer" />
            {me && <span className="badge gold hide-sm">⭐ {me.profile.starLabel}</span>}
            <Link href="/app/notifications" className="bell" aria-label="Notifications">🔔{!!me?.unread && <i>{me.unread > 99 ? "99+" : me.unread}</i>}</Link>
          </div>
          <div className="content">{children}</div>
        </div>
        <nav className="bottom-nav">
          {BOTTOM.map((n) => <Link key={n.href} href={n.href} className={on(n.href) ? "on" : ""}><span>{n.icon}</span>{n.label}</Link>)}
          <button onClick={() => setMore(true)}><span>☰</span>More</button>
        </nav>
        {more && (
          <div className="modal-bg" onClick={() => setMore(false)}>
            <div className="modal sheet" onClick={(e) => e.stopPropagation()}>
              {me && <div className="muted small" style={{ marginBottom: 6 }}>{me.profile.name} · {me.profile.freelancerId}</div>}
              {[...ALL, { href: "/app/notifications", label: "Notifications", icon: "🔔" }].map((n) => <Link key={n.href} href={n.href}><span>{n.icon}</span>{n.label}</Link>)}
              <a href="/" ><span>🌐</span>ZAMRA B2F website</a>
              <button className="btn ghost block" style={{ marginTop: 12 }} onClick={signOut}>Sign out</button>
            </div>
          </div>
        )}
      </div>
    </MeContext.Provider>
  );
}

export function Status({ s }: { s: string }) {
  return <span className={`badge ${STATUS_TONE[s] ?? ""}`}>{STATUS_LABEL[s] ?? s}</span>;
}

export function Stars({ level }: { level: string }) {
  const n = level === "STARTER" ? 0 : Number(level.replace("STAR", "")) || 0;
  return <span className="stars" aria-label={`${n} of 4 stars`}>{"★".repeat(n)}<span style={{ color: "#cbd5e1" }}>{"★".repeat(4 - n)}</span></span>;
}
