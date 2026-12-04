"use client";
// Admin → Customers: every customer account with its permanent ZB number (docs/crm.md).
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { adminApi } from "../../../lib/files";
import { ui } from "../../../lib/ui";
import { LEAD_COLOR, when } from "../leads/lead-ui";

type Row = {
  id: string; customerId: string | null; name: string | null; phone: string | null; email: string | null; phoneVerified: boolean;
  registeredAt: string; lastLoginAt: string | null; searches: number; lastSearchAt: string | null; bookings: number; paidBookings: number;
  lead: { id: string; status: string; label: string } | null; active: boolean;
};

export default function CustomersPage() {
  const [q, setQ] = useState("");
  const [segment, setSegment] = useState("");
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ customers: Row[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback((p = page, query = q) => {
    const s = new URLSearchParams({ page: String(p) });
    if (query.trim()) s.set("q", query.trim());
    if (segment) s.set("segment", segment);
    if (origin.length === 3) s.set("origin", origin);
    if (destination.length === 3) s.set("destination", destination);
    adminApi(`/api/admin/customers?${s}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [page, q, segment, origin, destination]);
  useEffect(() => { load(); }, [page, segment]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div style={{ maxWidth: 1200 }}>
      <h1 style={ui.h1}>Customers</h1>
      <p style={ui.sub}>Every customer account. The ZB number is given automatically at sign-up and never changes. Open a customer for their full history.</p>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {[["", "All customers"], ["booked", "Booked before"], ["not_booked", "Searched, never booked"], ["unbooked_many", "Several searches, no booking"], ["same_fare", "Keeps checking the same fare"]].map(([k, l]) => (
          <button key={k || "all"} style={ui.chip(segment === k)} onClick={() => { setSegment(k); setPage(1); }}>{l}</button>
        ))}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); load(1); }} style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <input style={{ ...ui.input, flex: "1 1 260px" }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="ZB number, name, mobile or email" />
        <input style={{ ...ui.input, width: 110 }} value={origin} maxLength={3} onChange={(e) => setOrigin(e.target.value.toUpperCase())} placeholder="From (CCJ)" />
        <input style={{ ...ui.input, width: 110 }} value={destination} maxLength={3} onChange={(e) => setDestination(e.target.value.toUpperCase())} placeholder="Interested in (DXB)" />
        <button style={ui.btn}>Search</button>
        {(q || origin || destination) && <button type="button" style={ui.ghost} onClick={() => { setQ(""); setOrigin(""); setDestination(""); setPage(1); setTimeout(() => load(1, ""), 0); }}>Clear</button>}
      </form>
      {error && <p style={ui.err}>{error}</p>}
      {data && (
        <div style={ui.card}>
          <p style={{ ...ui.muted, marginBottom: 8 }}>{data.total.toLocaleString("en-IN")} customer{data.total === 1 ? "" : "s"}</p>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>{["Customer ID", "Name", "Mobile", "Email", "Registered", "Searches", "Last search", "Bookings", "Lead"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
              <tbody>
                {data.customers.map((c) => (
                  <tr key={c.id}>
                    <td style={ui.td}><Link href={`/customers/${c.customerId ?? c.id}`} style={{ color: "#93c5fd", fontWeight: 700 }}>{c.customerId ?? "—"}</Link></td>
                    <td style={ui.td}>{c.name ?? "—"}{!c.active && <span style={ui.muted}> (inactive)</span>}</td>
                    <td style={ui.td}>{c.phone ?? "—"}{c.phone && c.phoneVerified && <span title="Verified" style={{ color: "#4ade80" }}> ✓</span>}</td>
                    <td style={ui.td}>{c.email ?? "—"}</td>
                    <td style={ui.td}>{when(c.registeredAt)}</td>
                    <td style={ui.td}>{c.searches}</td>
                    <td style={ui.td}>{c.lastSearchAt ? when(c.lastSearchAt) : "—"}</td>
                    <td style={ui.td}>{c.paidBookings}{c.bookings > c.paidBookings && <span style={ui.muted}> (+{c.bookings - c.paidBookings} unpaid)</span>}</td>
                    <td style={ui.td}>{c.lead ? <Link href={`/leads/${c.lead.id}`} style={{ color: LEAD_COLOR[c.lead.status] ?? "#e2e8f0", fontWeight: 700 }}>{c.lead.label}</Link> : "—"}</td>
                  </tr>
                ))}
                {!data.customers.length && <tr><td style={ui.td} colSpan={9}>No customers found.</td></tr>}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
              <button style={ui.ghost} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Previous</button>
              <span style={ui.muted}>Page {page} of {pages}</span>
              <button style={ui.ghost} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next →</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
