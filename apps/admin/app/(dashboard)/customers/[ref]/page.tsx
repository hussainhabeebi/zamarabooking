"use client";
// Admin → Customers → one customer: details, lead and follow-ups, searches, bookings, enquiries, WhatsApp and
// email history on one page (docs/crm.md).
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { adminApi } from "../../../../lib/files";
import { money, ui } from "../../../../lib/ui";
import { Badge, ContactButtons, History, when, type Activity } from "../../leads/lead-ui";

type Profile = {
  customer: { id: string; customerId: string | null; name: string | null; phone: string | null; email: string | null; phoneVerified: boolean; emailVerified: boolean;
    active: boolean; registeredAt: string; lastLoginAt: string | null; signUpMethod: string; preferences: { currency: string | null; language: string | null; whatsappOptIn: boolean } };
  stats: { searches: number; bookings: number; paidBookings: number; lastSearchAt: string | null };
  repeatedRoutes: { route: string; date: string; searches: number; last: string }[];
  searches: { id: string; origin: string; destination: string; departureDate: string; returnDate: string | null; passengers: number; cabin: string; outcome: string; lowestFare: number | null; currency: string; times: number; lastSeenAt: string; selectedFare: boolean; bookingId: string | null;
    flight: { airline: string | null; airlineCode: string | null; flightNumber: string | null; departureTime: string | null; stops: number | null } | null }[];
  signIns?: { method: string; label: string; device: string | null; country: string | null; at: string }[];
  bookings: { id: string; status: string; origin: string; destination: string; departureDate: string; pnr: string | null; amount: number; currency: string; passengers: number; leadPassenger: string | null; airline: string | null; flightNumber: string | null; paid: boolean; createdAt: string }[];
  whatsapp: { category: string; template: string | null; status: string; error: string | null; at: string }[];
  emails: { subject: string; category: string; status: string; error: string | null; at: string }[];
  enquiries: { kind: string; id: string; title: string; detail: string | null; status: string; at: string }[];
  lead: { id: string; status: string; statusLabel: string; assignedTo: { name: string } | null; followUpAt: string | null; origin: string | null; destination: string | null; departureDate: string | null } | null;
  history: Activity[];
  fareAlerts: { id: string; createdAt: string; origin: string; destination: string; travelDate: string; currency: string; previousFare: number | null;
    currentFare: number | null; difference: number | null; targetPrice: number; notifications: number; channels: string[] }[];
};

const TABS = ["Searches", "Bookings", "Fare alerts", "Sign-ins", "Enquiries", "WhatsApp", "Email"] as const;

export default function CustomerProfilePage() {
  const { ref } = useParams<{ ref: string }>();
  const [p, setP] = useState<Profile | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]>("Searches");
  const [history, setHistory] = useState<Activity[]>([]);
  const [busy, setBusy] = useState(false);

  const load = () => adminApi<Profile>(`/api/admin/customers/${encodeURIComponent(ref)}`).then((d) => { setP(d); setHistory(d.history); }).catch((e) => setError(e.message));
  useEffect(() => { void load(); }, [ref]); // eslint-disable-line react-hooks/exhaustive-deps

  async function makeLead() {
    if (!p) return;
    setBusy(true);
    try { await adminApi("/api/admin/leads", { method: "POST", body: JSON.stringify({ customer: p.customer.customerId ?? p.customer.id, note: "Added from the customer profile" }) }); await load(); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  if (error) return <div><Link href="/customers" style={{ color: "#93c5fd" }}>← Customers</Link><p style={ui.err}>{error}</p></div>;
  if (!p) return <p style={ui.muted}>Loading…</p>;
  const c = p.customer;
  const route = p.lead?.origin ? `${p.lead.origin}–${p.lead.destination}` : p.repeatedRoutes[0]?.route.replace(" → ", "–") ?? null;

  return (
    <div style={{ maxWidth: 1200 }}>
      <Link href="/customers" style={{ color: "#93c5fd", fontSize: 13 }}>← Customers</Link>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start", margin: "8px 0 16px" }}>
        <div>
          <h1 style={ui.h1}>{c.name ?? "Customer"} <span style={{ color: "#93c5fd" }}>{c.customerId}</span></h1>
          <p style={{ ...ui.sub, margin: 0 }}>{c.phone ?? "no mobile"}{c.phoneVerified && " ✓"} · {c.email ?? "no email"}{c.email && c.emailVerified && " ✓"}{!c.active && " · inactive"}</p>
        </div>
        {p.lead && <ContactButtons leadId={p.lead.id} phone={c.phone} email={c.email} name={c.name} route={route} onLogged={setHistory} />}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12, marginBottom: 16 }}>
        {[["Searches", p.stats.searches], ["Last search", when(p.stats.lastSearchAt)], ["Paid bookings", p.stats.paidBookings], ["All bookings", p.stats.bookings],
          ["Registered", when(c.registeredAt)], ["Last sign-in", when(c.lastLoginAt)]].map(([k, v]) => (
          <div key={String(k)} style={{ ...ui.card, marginBottom: 0 }}><div style={ui.muted}>{k}</div><div style={{ color: "#f1f5f9", fontWeight: 800, fontSize: 18 }}>{v}</div></div>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
        <section style={ui.card}>
          <h2 style={ui.h2}>Lead & follow-up</h2>
          {p.lead ? (
            <>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
                <Badge status={p.lead.status} label={p.lead.statusLabel} />
                <span style={ui.muted}>{p.lead.assignedTo ? `with ${p.lead.assignedTo.name}` : "not assigned"} · follow-up {when(p.lead.followUpAt)}</span>
                <Link href={`/leads/${p.lead.id}`} style={{ ...ui.btn, textDecoration: "none" }}>Open lead</Link>
              </div>
              <History items={history.slice(0, 8)} />
            </>
          ) : (
            <>
              <p style={{ ...ui.muted, marginBottom: 10 }}>No lead. Leads are created automatically from searches without a booking, or add one now.</p>
              <button style={ui.btn} disabled={busy} onClick={() => void makeLead()}>➕ Make this customer a lead</button>
            </>
          )}
        </section>
        <section style={ui.card}>
          <h2 style={ui.h2}>Details & preferences</h2>
          <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "6px 14px", ...ui.text }}>
            <dt style={ui.muted}>Customer ID</dt><dd>{c.customerId ?? "—"}</dd>
            <dt style={ui.muted}>Signed up with</dt><dd>{c.signUpMethod}</dd>
            <dt style={ui.muted}>WhatsApp messages</dt><dd>{c.preferences.whatsappOptIn ? "Agreed" : "Not agreed"}</dd>
            <dt style={ui.muted}>Currency</dt><dd>{c.preferences.currency ?? "—"}</dd>
            <dt style={ui.muted}>Language</dt><dd>{c.preferences.language ?? "—"}</dd>
          </dl>
          {p.repeatedRoutes.length > 0 && (
            <>
              <h3 style={{ ...ui.h2, fontSize: 13, margin: "14px 0 6px" }}>Routes searched most</h3>
              {p.repeatedRoutes.slice(0, 5).map((r) => <div key={r.route + r.date} style={ui.text}>{r.route} · {r.date} · <b>{r.searches}×</b> <span style={ui.muted}>last {when(r.last)}</span></div>)}
            </>
          )}
        </section>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0 12px" }}>
        {TABS.map((t) => {
          const n = { Searches: p.searches.length, Bookings: p.bookings.length, "Fare alerts": p.fareAlerts?.length ?? 0, "Sign-ins": p.signIns?.length ?? 0, Enquiries: p.enquiries.length, WhatsApp: p.whatsapp.length, Email: p.emails.length }[t];
          return <button key={t} style={ui.chip(tab === t)} onClick={() => setTab(t)}>{t} ({n})</button>;
        })}
      </div>
      <section style={ui.card}>
        <div style={{ overflowX: "auto" }}>
          {tab === "Searches" && <Table head={["Last searched", "Route", "Travel date", "Passengers", "Lowest fare shown", "Airline / flight", "Times", "Result"]}
            rows={p.searches.map((s) => [when(s.lastSeenAt), `${s.origin} → ${s.destination}`, s.departureDate + (s.returnDate ? ` – ${s.returnDate}` : ""), s.passengers,
              s.lowestFare === null ? "—" : money(s.lowestFare, s.currency), flightText(s.flight), s.times,
              s.bookingId ? <Link href={`/bookings/${s.bookingId}`} style={{ color: "#4ade80" }}>Booked</Link> : s.outcome !== "RESULTS" ? "No flights" : s.selectedFare ? "Chose a fare" : "Not booked"])} />}
          {tab === "Bookings" && <Table head={["Booked", "Route", "Travel", "Airline / flight", "Passenger", "Amount", "PNR", "Status"]}
            rows={p.bookings.map((b) => [<Link key="l" href={`/bookings/${b.id}`} style={{ color: "#93c5fd" }}>{when(b.createdAt)}</Link>, `${b.origin} → ${b.destination}`, String(b.departureDate).slice(0, 10),
              [b.airline, b.flightNumber].filter(Boolean).join(" ") || "—", `${b.leadPassenger ?? "—"}${b.passengers > 1 ? ` +${b.passengers - 1}` : ""}`, money(b.amount, b.currency), b.pnr ?? "—",
              `${b.status.replace(/_/g, " ")}${b.paid ? "" : " (unpaid)"}`])} />}
          {tab === "Fare alerts" && <Table head={["Set up", "Route", "Travel date", "Previous fare", "Current fare", "Difference", "Messages sent", "By"]}
            rows={(p.fareAlerts ?? []).map((a) => [when(a.createdAt), `${a.origin} → ${a.destination}`, a.travelDate,
              a.previousFare === null ? "—" : money(a.previousFare, a.currency), a.currentFare === null ? "—" : money(a.currentFare, a.currency),
              a.difference === null ? "—" : <span key="d" style={{ color: a.difference > 0 ? "#4ade80" : a.difference < 0 ? "#f87171" : undefined, fontWeight: 700 }}>{a.difference > 0 ? `▼ ${money(a.difference, a.currency)}` : a.difference < 0 ? `▲ ${money(-a.difference, a.currency)}` : "No change"}</span>,
              a.notifications, a.channels.join(", ")])} />}
          {tab === "Sign-ins" && <Table head={["Signed in", "How", "Device", "Country"]}
            rows={(p.signIns ?? []).map((x) => [when(x.at), x.label, x.device ?? "—", x.country ?? "—"])} />}
          {tab === "Enquiries" && <Table head={["Date", "Type", "Subject", "Detail", "Status"]}
            rows={p.enquiries.map((e) => [when(e.at), e.kind, e.title, e.detail ?? "—", e.status])} />}
          {tab === "WhatsApp" && <Table head={["Sent", "Type", "Template", "Status", "Error"]}
            rows={p.whatsapp.map((w) => [when(w.at), w.category, w.template ?? "—", w.status, w.error ?? ""])} />}
          {tab === "Email" && <Table head={["Sent", "Subject", "Type", "Status", "Error"]}
            rows={p.emails.map((e) => [when(e.at), e.subject, e.category, e.status, e.error ?? ""])} />}
        </div>
      </section>
    </div>
  );
}

function flightText(f: Profile["searches"][number]["flight"]) {
  if (!f) return "—";
  const name = [f.airline, f.flightNumber].filter(Boolean).join(" ");
  const time = f.departureTime && /T\d\d:\d\d/.test(f.departureTime) ? f.departureTime.slice(11, 16) : null;
  const stops = f.stops === null ? null : f.stops === 0 ? "non-stop" : `${f.stops} stop${f.stops > 1 ? "s" : ""}`;
  return [name || null, [time, stops].filter(Boolean).join(", ") || null].filter(Boolean).join(" · ") || "—";
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead><tr>{head.map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
      <tbody>
        {rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} style={ui.td}>{v}</td>)}</tr>)}
        {!rows.length && <tr><td style={ui.td} colSpan={head.length}>Nothing yet.</td></tr>}
      </tbody>
    </table>
  );
}
