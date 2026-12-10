"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { getToken } from "../lib/api";
import { useSite, waLink } from "../lib/site";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/about", label: "About ZAMRA B2F" },
  { href: "/courses", label: "Courses" },
  { href: "/portal", label: "zamrabooking.com Portal" },
  { href: "/contact", label: "Contact Us" },
];

export default function SiteShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { site } = useSite();
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => { setSignedIn(!!getToken()); setOpen(false); }, [path]);
  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  const s = site?.settings;

  return (
    <>
      <header className="site-head">
        <div className="in">
          <Link href="/" className="brand"><img src="/logo.png" alt="" /><span>ZAMRA <b>B2F</b></span></Link>
          <nav className="site-nav">{NAV.map((n) => <Link key={n.href} href={n.href} className={on(n.href) ? "on" : ""}>{n.label}</Link>)}</nav>
          <div className="actions">
            {signedIn ? <Link className="btn sm" href="/app">My Dashboard</Link> : (
              <>
                <Link className="btn ghost sm hide-sm" href="/login">Login</Link>
                <Link className="btn accent sm" href="/register">Register</Link>
              </>
            )}
            <button className="menu-btn" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "✕" : "☰"}</button>
          </div>
        </div>
        {open && (
          <nav className="mobile-nav">
            {NAV.map((n) => <Link key={n.href} href={n.href}>{n.label}</Link>)}
            {signedIn ? <Link href="/app">My Dashboard</Link> : <><Link href="/login">Login</Link><Link href="/register">Register</Link></>}
          </nav>
        )}
      </header>
      <main>{children}</main>
      <footer className="site-foot">
        <div className="wrap">
          <div>
            <b>{s?.siteName ?? "ZAMRA B2F"}</b>
            <p style={{ marginTop: 8 }}>{s?.tagline ?? "Learn flight ticketing. Start your own freelance ticketing business."}</p>
            <p className="tiny">An initiative of ZAMRA TRAVELS · b2f.zamrabooking.com</p>
          </div>
          <div>
            <b>Explore</b>
            {NAV.slice(1).map((n) => <Link key={n.href} href={n.href}>{n.label}</Link>)}
          </div>
          <div>
            <b>Get in touch</b>
            {s?.whatsapp && <a href={waLink(s.whatsapp)} target="_blank" rel="noreferrer">WhatsApp {s.whatsapp}</a>}
            {s?.phone && <a href={`tel:${s.phone}`}>{s.phone}</a>}
            {s?.email && <a href={`mailto:${s.email}`}>{s.email}</a>}
            <Link href="/register">Become a freelancer</Link>
            <Link href="/login">Freelancer login</Link>
          </div>
        </div>
      </footer>
      {s?.whatsapp && <a className="wa-float" href={waLink(s.whatsapp)} target="_blank" rel="noreferrer" aria-label="Chat on WhatsApp">💬</a>}
    </>
  );
}
