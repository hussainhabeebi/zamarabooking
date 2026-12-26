"use client";
// Admin → ZAMRA B2F → Website settings (b2f.zamrabooking.com) and Contact Us enquiries.
import { useCallback, useEffect, useState } from "react";
import { ui } from "../../../../lib/ui";
import { B2F_SITE, Field, LEVELS, Page, Pill, b2fApi, input, when } from "../../../../lib/b2f";

export default function SettingsPage() {
  const [tab, setTab] = useState<"site" | "enquiries">("site");
  useEffect(() => { if (new URLSearchParams(window.location.search).get("tab") === "enquiries") setTab("enquiries"); }, []);
  return (
    <Page title="B2F website settings" sub={`Content and contact details for ${B2F_SITE.replace("https://", "")}, payment instructions, Mode 2 access and automatic messages.`}
      actions={<a href={B2F_SITE} target="_blank" rel="noreferrer" style={{ ...ui.ghost, textDecoration: "none" }}>Open the website ↗</a>}>
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        <button style={ui.chip(tab === "site")} onClick={() => setTab("site")}>Settings</button>
        <button style={ui.chip(tab === "enquiries")} onClick={() => setTab("enquiries")}>Contact Us enquiries</button>
      </div>
      {tab === "site" ? <SiteSettings /> : <Enquiries />}
    </Page>
  );
}

function SiteSettings() {
  const [s, setS] = useState<any>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { b2fApi("/settings").then((r) => setS({ ...r.settings, staffPhones: (r.settings.staffPhones ?? []).join("\n") })).catch((e) => setMsg({ err: e.message })); }, []);
  if (!s) return <p style={ui.muted}>{msg.err ?? "Loading…"}</p>;
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setS({ ...s, [k]: e.target.value });
  async function save() {
    setBusy(true); setMsg({});
    try { const r = await b2fApi("/settings", "PUT", s); setS({ ...r.settings, staffPhones: r.settings.staffPhones.join("\n") }); setMsg({ ok: "Saved. The website shows the changes within a minute." }); }
    catch (e) { setMsg({ err: (e as Error).message }); } finally { setBusy(false); }
  }
  const two = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 10 } as const;
  return (
    <>
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={ui.card}>
        <h2 style={ui.h2}>Website</h2>
        <div style={{ display: "grid", gap: 10 }}>
          <div style={two}><Field label="Site name"><input style={input} value={s.siteName} onChange={set("siteName")} /></Field><Field label="Tagline"><input style={input} value={s.tagline} onChange={set("tagline")} /></Field></div>
          <Field label="About ZAMRA B2F (home and About pages)"><textarea style={{ ...input, minHeight: 110 }} value={s.about} onChange={set("about")} /></Field>
          <div style={two}>
            <Field label="WhatsApp number (website button)"><input style={input} value={s.whatsapp} onChange={set("whatsapp")} placeholder="+91…" /></Field>
            <Field label="Phone"><input style={input} value={s.phone} onChange={set("phone")} /></Field>
            <Field label="Email"><input style={input} value={s.email} onChange={set("email")} /></Field>
          </div>
          <Field label="Address"><textarea style={{ ...input, minHeight: 60 }} value={s.address} onChange={set("address")} /></Field>
        </div>
      </div>
      <div style={ui.card}>
        <h2 style={ui.h2}>Registration, course payments & wallet</h2>
        <div style={{ display: "grid", gap: 10 }}>
          <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={!!s.requireApproval} onChange={(e) => setS({ ...s, requireApproval: e.target.checked })} /> New registrations wait for staff approval before they can sign in</label>
          <div style={two}><Field label="UPI ID (course fees and wallet QR top-ups)"><input style={input} value={s.upiId} onChange={set("upiId")} placeholder="zamra@bank" /></Field></div>
          <Field label="Payment instructions (bank account, UPI, what to write in the remark)"><textarea style={{ ...input, minHeight: 90 }} value={s.paymentInstructions} onChange={set("paymentInstructions")} /></Field>
        </div>
      </div>
      <div style={ui.card}>
        <h2 style={ui.h2}>Mode 2 — direct booking portal</h2>
        <div style={{ display: "grid", gap: 10 }}>
          <div style={two}>
            <Field label="Booking portal address"><input style={input} value={s.bookingPortalUrl} onChange={set("bookingPortalUrl")} /></Field>
            <Field label="Lowest star level that can apply"><select style={input} value={s.directMinLevel} onChange={set("directMinLevel")}>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          </div>
          <Field label="Who can get direct access (shown to freelancers)"><textarea style={{ ...input, minHeight: 60 }} value={s.directCriteria} onChange={set("directCriteria")} /></Field>
          <p style={ui.muted}>After approving a freelancer for Mode 2 (Freelancers → open one), create their portal login under Agents so they can book directly.</p>
        </div>
      </div>
      <div style={ui.card}>
        <h2 style={ui.h2}>Staff alerts & automatic messages</h2>
        <div style={{ display: "grid", gap: 10 }}>
          <div style={two}>
            <Field label="Staff WhatsApp numbers (one per line) — new registrations, payments, booking requests"><textarea style={{ ...input, minHeight: 70 }} value={s.staffPhones} onChange={set("staffPhones")} /></Field>
            <Field label="Staff email for the same alerts"><input style={input} value={s.staffEmail} onChange={set("staffEmail")} /></Field>
          </div>
          <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={s.walletPayQuotes !== false} onChange={(e) => setS({ ...s, walletPayQuotes: e.target.checked })} /> Freelancers pay approved fare quotes from their wallet (they top up by UPI QR to the UPI ID above)</label>
          <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={!!s.weeklyReport} onChange={(e) => setS({ ...s, weeklyReport: e.target.checked })} /> Send every active freelancer a weekly performance report on Monday</label>
        </div>
      </div>
      <button style={ui.btn} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save settings"}</button>
    </>
  );
}

const ENQ: Record<string, [string, string]> = { NEW: ["New", "#f87171"], CONTACTED: ["Contacted", "#fbbf24"], CLOSED: ["Closed", "#94a3b8"] };

function Enquiries() {
  const [status, setStatus] = useState("NEW");
  const [items, setItems] = useState<any[] | null>(null);
  const load = useCallback(() => { b2fApi(`/enquiries${status ? `?status=${status}` : ""}`).then((r) => setItems(r.enquiries)).catch(() => setItems([])); }, [status]);
  useEffect(() => { load(); }, [load]);
  const mark = (id: string, s: string) => b2fApi(`/enquiries/${id}`, "PATCH", { status: s }).then(load);
  return (
    <>
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>{[["NEW", "New"], ["CONTACTED", "Contacted"], ["CLOSED", "Closed"], ["", "All"]].map(([k, l]) => <button key={k} style={ui.chip(status === k)} onClick={() => setStatus(k)}>{l}</button>)}</div>
      <div style={{ ...ui.card, overflowX: "auto" }}>
        {!items ? <p style={ui.muted}>Loading…</p> : items.length === 0 ? <p style={ui.muted}>No enquiries.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}><thead><tr>{["Received", "From", "Message", "Status", ""].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{items.map((x) => (
              <tr key={x.id}>
                <td style={ui.td}>{when(x.createdAt)}</td>
                <td style={ui.td}><b>{x.name}</b><br /><span style={ui.muted}>{x.phone}{x.email ? ` · ${x.email}` : ""}</span><br />
                  {x.phone && <a style={{ color: "#4ade80", fontSize: 12 }} target="_blank" rel="noreferrer" href={`https://wa.me/${String(x.phone).replace(/\D/g, "")}`}>WhatsApp</a>}</td>
                <td style={{ ...ui.td, whiteSpace: "pre-line", maxWidth: 420 }}>{x.message}</td>
                <td style={ui.td}><Pill text={ENQ[x.status]?.[0] ?? x.status} color={ENQ[x.status]?.[1] ?? "#94a3b8"} /></td>
                <td style={ui.td}>{x.status !== "CONTACTED" && <button style={{ ...ui.ghost, padding: "4px 8px" }} onClick={() => mark(x.id, "CONTACTED")}>Contacted</button>} {x.status !== "CLOSED" && <button style={{ ...ui.ghost, padding: "4px 8px" }} onClick={() => mark(x.id, "CLOSED")}>Close</button>}</td>
              </tr>
            ))}</tbody></table>
        )}
      </div>
    </>
  );
}
