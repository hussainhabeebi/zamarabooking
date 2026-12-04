"use client";
// Admin → Today: the most important numbers first (leads to call, today's customers and bookings), then
// shortcuts. Each card opens the page behind it. Staff only see the cards of their sections.
import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { adminApi } from "../../../lib/files";
import { money, ui } from "../../../lib/ui";

type Summary = { open: number; hot: number; due: number; unassigned: number; mine: number; booked30: number };
type Overview = {
  searchTracking: boolean; visitors: number; searches: number; searchers: number; paidBookings: number; abandonedSearches: number;
  website: { byCurrency: { currency: string; created: number; paid: number; revenue: number }[] };
  activeFareAlerts: { count: number; capped: boolean } | null;
};
type Booking = { id: string; status: string; origin: string; destination: string; departureDate: string; totalAmount: string; currency: string; pnr: string | null; createdAt: string; contactPhone: string | null };

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const num = (n: number) => n.toLocaleString("en-IN");

export default function TodayPage() {
  const [leads, setLeads] = useState<Summary | null>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [recent, setRecent] = useState<Booking[] | null>(null);
  const [newCustomers, setNewCustomers] = useState<number | null>(null);

  useEffect(() => {
    const d = today();
    adminApi<Summary>("/api/admin/leads/summary").then(setLeads).catch(() => {});
    adminApi<Overview>(`/api/admin/analytics/overview?from=${d}&to=${d}`).then(setOv).catch(() => {});
    adminApi<{ bookings: Booking[] }>("/api/admin/bookings?limit=8").then((r) => setRecent(r.bookings)).catch(() => {});
    adminApi<{ customers: { registeredAt: string }[] }>("/api/admin/customers").then((r) => {
      const start = new Date(Date.parse(`${d}T00:00:00+05:30`)).toISOString();
      setNewCustomers(r.customers.filter((c) => c.registeredAt >= start).length);
    }).catch(() => {});
  }, []);

  const inr = ov?.website.byCurrency.find((x) => x.currency === "INR");
  const other = ov?.website.byCurrency.filter((x) => x.currency !== "INR" && x.revenue > 0) ?? [];

  return (
    <div style={{ maxWidth: 1100 }}>
      <h1 style={ui.h1}>Today</h1>
      <p style={ui.sub}>{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>

      {leads && (
        <section style={{ marginBottom: 22 }}>
          <h2 style={ui.h2}>Leads to work on</h2>
          <div style={grid}>
            <Card href="/leads?due=1" label="Follow-ups due today" value={num(leads.due)} color="#f87171" big />
            <Card href="/leads?status=HOT" label="Hot leads" value={num(leads.hot)} color="#fb923c" big />
            <Card href="/leads?assigned=me" label="My open leads" value={num(leads.mine)} color="#60a5fa" />
            <Card href="/leads?assigned=none" label="Not assigned" value={num(leads.unassigned)} color="#fbbf24" />
            <Card href="/leads?status=OPEN" label="All open leads" value={num(leads.open)} color="#94a3b8" />
            <Card href="/leads?status=BOOKED" label="Leads booked (30 days)" value={num(leads.booked30)} color="#4ade80" />
          </div>
        </section>
      )}

      {ov && (
        <section style={{ marginBottom: 22 }}>
          <h2 style={ui.h2}>Website today</h2>
          {!ov.searchTracking && <p style={ui.err}>Search tracking is off, so searches and leads are not being recorded. Turn it on in Analytics → Overview.</p>}
          <div style={grid}>
            <Card href="/analytics" label="Visitors" value={num(ov.visitors)} color="#60a5fa" />
            {newCustomers !== null && <Card href="/customers" label="New customers" value={num(newCustomers)} color="#a78bfa" />}
            <Card href="/analytics" label="Flight searches" value={num(ov.searches)} color="#38bdf8" sub={`${num(ov.searchers)} people`} />
            <Card href="/bookings" label="Bookings made" value={num(inr?.created ?? 0)} color="#fbbf24" />
            <Card href="/bookings" label="Paid bookings" value={num(ov.paidBookings)} color="#4ade80" />
            <Card href="/finance" label="Revenue" value={money(inr?.revenue ?? 0)} color="#4ade80" sub={other.map((o) => money(o.revenue, o.currency)).join(" · ") || undefined} />
            {ov.activeFareAlerts && <Card href="/analytics" label="Active fare alerts" value={`${num(ov.activeFareAlerts.count)}${ov.activeFareAlerts.capped ? "+" : ""}`} color="#f472b6" />}
          </div>
        </section>
      )}

      {recent && (
        <section style={ui.card}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <h2 style={{ ...ui.h2, margin: 0 }}>Latest bookings</h2>
            <Link href="/bookings" style={{ color: "#93c5fd", fontSize: 13 }}>All bookings →</Link>
          </div>
          {recent.length === 0 ? <p style={ui.muted}>No bookings yet.</p> : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr>{["Booked", "Route", "Travel", "Amount", "PNR", "Status"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
                <tbody>
                  {recent.map((b) => (
                    <tr key={b.id}>
                      <td style={ui.td}><Link href={`/bookings/${b.id}`} style={{ color: "#93c5fd" }}>{new Date(b.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</Link></td>
                      <td style={ui.td}>{b.origin} → {b.destination}</td>
                      <td style={ui.td}>{String(b.departureDate).slice(0, 10)}</td>
                      <td style={ui.td}>{money(b.totalAmount, b.currency)}</td>
                      <td style={ui.td}>{b.pnr ?? "—"}</td>
                      <td style={ui.td}>{b.status.replace(/_/g, " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section>
        <h2 style={ui.h2}>Shortcuts</h2>
        <div style={grid}>
          {[
            ["/customers", "🧑 Find a customer", "By ZB number, name or mobile"],
            ["/leads", "➕ Add a lead", "Walk-in or phone enquiry"],
            ["/cancellations", "↩️ Cancellations", "Requests to handle"],
            ["/support", "🛟 Support", "Customer requests"],
            ["/analytics", "📈 Reports", "Sectors, dates, revenue, CSV"],
            ["/users", "🧑‍💼 Staff", "Add staff and set what they can open"],
          ].map(([href, title, desc]) => (
            <Link key={href} href={href} style={{ ...ui.card, marginBottom: 0, textDecoration: "none", display: "block" }}>
              <div style={{ color: "#f1f5f9", fontWeight: 700, fontSize: 14 }}>{title}</div>
              <div style={ui.muted}>{desc}</div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

const grid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 12 };

function Card({ href, label, value, color, sub, big }: { href: string; label: string; value: string; color: string; sub?: string; big?: boolean }) {
  return (
    <Link href={href} style={{ ...ui.card, marginBottom: 0, borderTop: `3px solid ${color}`, textDecoration: "none", display: "block", padding: big ? 18 : 14 }}>
      <div style={{ color: "#94a3b8", fontSize: 12, fontWeight: 600 }}>{label}</div>
      <div style={{ color: "#f1f5f9", fontSize: big ? 30 : 24, fontWeight: 800, marginTop: 4 }}>{value}</div>
      {sub && <div style={ui.muted}>{sub}</div>}
    </Link>
  );
}
