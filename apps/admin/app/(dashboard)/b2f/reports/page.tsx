"use client";
// Admin → ZAMRA B2F → Reports & analytics: freelancer performance (with CSV) and the 12-month trend.
import { useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import { Field, Page, b2fApi, b2fDownload, input } from "../../../../lib/b2f";

export default function ReportsPage() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [d, setD] = useState<{ rows: any[]; totals: { requests: number; ticketed: number; value: number; fees: number } } | null>(null);
  const [trend, setTrend] = useState<any[] | null>(null);
  const [sort, setSort] = useState("ticketed");
  const [error, setError] = useState("");
  const qs = () => { const q = new URLSearchParams(); if (from) q.set("from", from); if (to) q.set("to", to); return q; };
  useEffect(() => { b2fApi(`/reports/performance?${qs()}`).then(setD).catch((e) => setError(e.message)); }, [from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { b2fApi("/reports/trend").then((r) => setTrend(r.months)).catch(() => setTrend([])); }, []);
  const rows = d ? [...d.rows].sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : (b[sort] ?? 0) - (a[sort] ?? 0))) : [];
  const max = Math.max(1, ...(trend ?? []).map((m) => Math.max(m.registrations, m.requests)));
  const th = (k: string, l: string) => <th style={{ ...ui.th, cursor: "pointer", color: sort === k ? "#e2e8f0" : ui.th.color }} onClick={() => setSort(k)}>{l}</th>;
  return (
    <Page title="Reports & analytics" sub="Booking requests and conversion are counted for the dates chosen; scores, customers and courses are as of today."
      actions={<button style={ui.ghost} onClick={() => { const q = qs(); q.set("format", "csv"); b2fDownload(`/reports/performance?${q}`, `b2f-performance${from ? `-${from}` : ""}${to ? `-${to}` : ""}.csv`).catch((e) => setError(e.message)); }}>Download CSV</button>}>
      {error && <div style={ui.err}>{error}</div>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end", marginBottom: 12 }}>
        <Field label="From"><input type="date" style={input} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" style={input} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {(from || to) && <button style={ui.ghost} onClick={() => { setFrom(""); setTo(""); }}>All time</button>}
      </div>
      {d && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 16 }}>
          {[["Booking requests", d.totals.requests], ["Tickets issued", d.totals.ticketed], ["Ticketed value", money(d.totals.value)], ["Course fees received", money(d.totals.fees)]].map(([l, v]) => (
            <div key={String(l)} style={{ ...ui.card, marginBottom: 0 }}><div style={ui.muted}>{l}</div><div style={{ color: "#f1f5f9", fontSize: 22, fontWeight: 800 }}>{v}</div></div>
          ))}
        </div>
      )}
      <div style={ui.card}>
        <h2 style={ui.h2}>Last 12 months</h2>
        {!trend ? <p style={ui.muted}>Loading…</p> : (
          <>
            <div style={{ display: "flex", gap: 6, alignItems: "flex-end", height: 140, overflowX: "auto" }}>
              {trend.map((m) => (
                <div key={m.month} style={{ flex: 1, minWidth: 34, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                  <div style={{ display: "flex", gap: 2, alignItems: "flex-end", height: 110 }}>
                    <div title={`${m.registrations} registrations`} style={{ width: 9, height: `${(m.registrations / max) * 100}%`, minHeight: 2, background: "#60a5fa", borderRadius: 2 }} />
                    <div title={`${m.requests} requests`} style={{ width: 9, height: `${(m.requests / max) * 100}%`, minHeight: 2, background: "#fbbf24", borderRadius: 2 }} />
                    <div title={`${m.ticketed} ticketed`} style={{ width: 9, height: `${(m.ticketed / max) * 100}%`, minHeight: 2, background: "#4ade80", borderRadius: 2 }} />
                  </div>
                  <span style={{ ...ui.muted, fontSize: 10 }}>{new Date(`${m.month}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short" })}</span>
                </div>
              ))}
            </div>
            <div style={{ ...ui.muted, display: "flex", gap: 14, marginTop: 6 }}><span style={{ color: "#60a5fa" }}>■ Registrations</span><span style={{ color: "#fbbf24" }}>■ Booking requests</span><span style={{ color: "#4ade80" }}>■ Ticketed</span></div>
            <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 10 }}><thead><tr>{["Month", "Registrations", "Payments approved", "Fees", "Requests", "Ticketed"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
              <tbody>{[...trend].reverse().map((m) => <tr key={m.month}><td style={ui.td}>{m.month}</td><td style={ui.td}>{m.registrations}</td><td style={ui.td}>{m.paymentsApproved}</td><td style={ui.td}>{money(m.fees)}</td><td style={ui.td}>{m.requests}</td><td style={ui.td}>{m.ticketed}</td></tr>)}</tbody></table>
          </>
        )}
      </div>
      <div style={{ ...ui.card, overflowX: "auto" }}>
        <h2 style={ui.h2}>Freelancer performance</h2>
        {!d ? <p style={ui.muted}>Loading…</p> : rows.length === 0 ? <p style={ui.muted}>No freelancers yet.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>{th("name", "Freelancer")}{th("overall", "Score")}<th style={ui.th}>Ranking</th>{th("requests", "Requests")}{th("ticketed", "Ticketed")}{th("conversion", "Conv. %")}{th("ticketedValue", "Value")}{th("open", "Open")}{th("customers", "Customers")}{th("coursesCompleted", "Courses done")}{th("feesPaid", "Fees paid")}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td style={ui.td}><b>{r.code}</b> {r.name}<br /><span style={ui.muted}>{r.city ?? ""} {r.status !== "ACTIVE" ? `· ${r.status}` : ""}</span></td>
                <td style={ui.td}>{r.overall}</td><td style={ui.td}>{r.starLabel}</td><td style={ui.td}>{r.requests}</td><td style={ui.td}>{r.ticketed}</td><td style={ui.td}>{r.conversion}%</td>
                <td style={ui.td}>{money(r.ticketedValue)}</td><td style={ui.td}>{r.open}</td><td style={ui.td}>{r.customers}</td><td style={ui.td}>{r.coursesCompleted}/{r.coursesActive}</td><td style={ui.td}>{money(r.feesPaid)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </Page>
  );
}
