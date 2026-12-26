"use client";
// Admin → ZAMRA B2F: overview (docs/b2f.md).
import Link from "next/link";
import { useEffect, useState } from "react";
import { money, ui } from "../../../lib/ui";
import { B2F_SITE, FREELANCER_STATUS, Page, Pill, b2fApi, when } from "../../../lib/b2f";

type Dash = {
  freelancers: Record<string, number>; pendingPayments: number; pendingTopups?: number; revenue: { total: number; month: number }; bookings: Record<string, number>; openBookings: number;
  newEnquiries: number; upcoming: { id: string; title: string; scheduledAt: string; course: string }[];
  recentRegistrations: { id: string; freelancerCode: string; name: string; phone: string; city: string | null; status: string; createdAt: string }[];
  levels: { key: string; label: string; count: number }[];
};

export default function B2fDashboard() {
  const [d, setD] = useState<Dash | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { b2fApi<Dash>("/dashboard").then(setD).catch((e) => setError(e.message)); }, []);
  const tile = (label: string, value: string | number, href: string, hot = false) => (
    <Link href={href} style={{ ...ui.card, marginBottom: 0, textDecoration: "none", borderColor: hot ? "#b45309" : "#334155" }}>
      <div style={{ fontSize: 26, fontWeight: 800, color: hot ? "#fbbf24" : "#f1f5f9" }}>{value}</div><div style={ui.muted}>{label}</div>
    </Link>
  );
  return (
    <Page title="ZAMRA B2F" sub="Freelancer training, ticketing support, booking management and business growth." actions={<a style={ui.ghost} href={B2F_SITE} target="_blank" rel="noreferrer">Open b2f.zamrabooking.com ↗</a>}>
      {error && <div style={ui.err}>{error}</div>}
      {!d ? <p style={ui.muted}>Loading…</p> : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 16 }}>
            {tile("Active freelancers", d.freelancers.ACTIVE ?? 0, "/b2f/freelancers?status=ACTIVE")}
            {tile("Waiting approval", d.freelancers.PENDING ?? 0, "/b2f/freelancers?status=PENDING", (d.freelancers.PENDING ?? 0) > 0)}
            {tile("Payments to verify", d.pendingPayments, "/b2f/payments", d.pendingPayments > 0)}
            {tile("Wallet top-ups to verify", d.pendingTopups ?? 0, "/b2f/wallet", (d.pendingTopups ?? 0) > 0)}
            {tile("Open booking requests", d.openBookings, "/b2f/bookings", d.openBookings > 0)}
            {tile("Tickets issued", d.bookings.TICKETED ?? 0, "/b2f/bookings?status=TICKETED")}
            {tile("Course fees this month", money(d.revenue.month), "/b2f/reports")}
            {tile("New enquiries", d.newEnquiries, "/b2f/settings?tab=enquiries", d.newEnquiries > 0)}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
            <div style={ui.card}>
              <h2 style={ui.h2}>Latest registrations</h2>
              {d.recentRegistrations.length === 0 ? <p style={ui.muted}>None yet.</p> : d.recentRegistrations.map((f) => (
                <Link key={f.id} href={`/b2f/freelancers?open=${f.id}`} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "8px 0", borderBottom: "1px solid #1f2a3c", textDecoration: "none" }}>
                  <span style={ui.text}><b>{f.freelancerCode}</b> · {f.name}<br /><span style={ui.muted}>{f.phone}{f.city ? ` · ${f.city}` : ""} · {when(f.createdAt)}</span></span>
                  <Pill text={FREELANCER_STATUS[f.status]?.[0] ?? f.status} color={FREELANCER_STATUS[f.status]?.[1] ?? "#94a3b8"} />
                </Link>
              ))}
            </div>
            <div style={ui.card}>
              <h2 style={ui.h2}>Upcoming classes</h2>
              {d.upcoming.length === 0 ? <p style={ui.muted}>No classes scheduled. <Link href="/b2f/courses" style={{ color: "#60a5fa" }}>Schedule one</Link></p> : d.upcoming.map((k) => (
                <div key={k.id} style={{ padding: "8px 0", borderBottom: "1px solid #1f2a3c", ...ui.text }}><b>{k.title}</b><br /><span style={ui.muted}>{k.course} · {when(k.scheduledAt)}</span></div>
              ))}
            </div>
            <div style={ui.card}>
              <h2 style={ui.h2}>Star ranking</h2>
              {d.levels.map((l) => <div key={l.key} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", ...ui.text }}><span>⭐ {l.label}</span><b>{l.count}</b></div>)}
              <Link href="/b2f/freelancers" style={{ color: "#60a5fa", fontSize: 13 }}>Manage rankings →</Link>
            </div>
          </div>
        </>
      )}
    </Page>
  );
}
