"use client";
// Admin → ZAMRA B2F → Notifications: announcements to freelancers on the website, WhatsApp and email.
import { useCallback, useEffect, useState } from "react";
import { ui } from "../../../../lib/ui";
import { Field, LEVELS, Page, b2fApi, input, when } from "../../../../lib/b2f";

const AUTO = [
  "Registration welcome with the Freelancer ID",
  "Payment approved / rejected — course access opens on approval",
  "New class scheduled; reminders a day before and 2 hours before each live class",
  "Assignment due within 24 hours (only to those who have not submitted)",
  "Every booking request update: quote, ticket, cancellation, messages",
  "Fare quote waiting for approval after 24 hours",
  "Customer follow-up reminders on the follow-up date (9 am)",
  "Weekly performance report every Monday (can be turned off in Settings)",
  "Star ranking changes, Mode 2 booking portal approval",
];

export default function NotificationsPage() {
  const [f, setF] = useState({ target: "ALL", level: "STARTER", courseId: "", freelancerId: "", title: "", body: "", link: "", whatsapp: true, email: false });
  const [courses, setCourses] = useState<{ id: string; title: string }[]>([]);
  const [who, setWho] = useState<{ id: string; freelancerCode: string; name: string }[]>([]);
  const [search, setSearch] = useState("");
  const [sent, setSent] = useState<any[] | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const [busy, setBusy] = useState(false);
  const loadSent = useCallback(() => { b2fApi("/notifications").then((r) => setSent(r.sent)).catch(() => setSent([])); }, []);
  useEffect(() => { loadSent(); b2fApi("/courses").then((r) => setCourses(r.courses)).catch(() => {}); }, [loadSent]);
  useEffect(() => {
    if (f.target !== "ONE" || search.trim().length < 2) { setWho([]); return; }
    const t = setTimeout(() => b2fApi(`/freelancers?status=ACTIVE&q=${encodeURIComponent(search.trim())}`).then((r) => setWho(r.freelancers)).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [search, f.target]);
  async function send() {
    setBusy(true); setMsg({});
    try { const r = await b2fApi("/notifications", "POST", f); setMsg({ ok: `Sent to ${r.recipients} freelancer(s).` }); setF({ ...f, title: "", body: "", link: "" }); setTimeout(loadSent, 1500); }
    catch (e) { setMsg({ err: (e as Error).message }); } finally { setBusy(false); }
  }
  return (
    <Page title="Notifications" sub="Send an announcement. It appears in the freelancer's bell on the website, and on WhatsApp / email if ticked.">
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
        <div style={ui.card}>
          <h2 style={ui.h2}>New announcement</h2>
          <div style={{ display: "grid", gap: 10 }}>
            <Field label="Send to"><select style={input} value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}>
              <option value="ALL">All active freelancers</option><option value="LEVEL">One star level</option><option value="COURSE">Students of a course</option><option value="ONE">One freelancer</option></select></Field>
            {f.target === "LEVEL" && <Field label="Star level"><select style={input} value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}
            {f.target === "COURSE" && <Field label="Course"><select style={input} value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value })}><option value="">Choose…</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></Field>}
            {f.target === "ONE" && <Field label="Freelancer (search name, mobile or ZB2F ID)">
              <input style={input} value={search} onChange={(e) => { setSearch(e.target.value); setF({ ...f, freelancerId: "" }); }} />
              {who.length > 0 && !f.freelancerId && <div style={{ border: "1px solid #334155", borderRadius: 8, marginTop: 4 }}>{who.slice(0, 8).map((x) => (
                <div key={x.id} style={{ ...ui.text, padding: "6px 10px", cursor: "pointer" }} onClick={() => { setF({ ...f, freelancerId: x.id }); setSearch(`${x.freelancerCode} · ${x.name}`); }}>{x.freelancerCode} · {x.name}</div>))}</div>}
            </Field>}
            <Field label="Title"><input style={input} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field label="Message"><textarea style={{ ...input, minHeight: 110 }} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
            <Field label="Open this page when tapped (optional)"><select style={input} value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })}>
              <option value="">—</option><option value="/app/courses">Courses</option><option value="/app/posters">Fare posters</option><option value="/app/posters?kind=MARKETING">Marketing posters</option>
              <option value="/app/materials">Study materials</option><option value="/app/bookings/new">New booking request</option><option value="/app/ranking">Star ranking</option></select></Field>
            <div style={{ display: "flex", gap: 16 }}>
              <label style={{ ...ui.text, display: "flex", gap: 6 }}><input type="checkbox" checked={f.whatsapp} onChange={(e) => setF({ ...f, whatsapp: e.target.checked })} /> WhatsApp</label>
              <label style={{ ...ui.text, display: "flex", gap: 6 }}><input type="checkbox" checked={f.email} onChange={(e) => setF({ ...f, email: e.target.checked })} /> Email</label>
            </div>
            <button style={ui.btn} disabled={busy || !f.title || !f.body || (f.target === "ONE" && !f.freelancerId) || (f.target === "COURSE" && !f.courseId)} onClick={send}>{busy ? "Sending…" : "Send"}</button>
          </div>
        </div>
        <div style={ui.card}>
          <h2 style={ui.h2}>Sent automatically</h2>
          <ul style={{ ...ui.text, paddingLeft: 18, lineHeight: 1.8, margin: 0 }}>{AUTO.map((a) => <li key={a}>{a}</li>)}</ul>
          <p style={ui.muted}>WhatsApp uses the same WhatsApp Business connection as customer messages (Integrations). Staff alerts go to the numbers in B2F Settings.</p>
        </div>
      </div>
      <div style={ui.card}>
        <h2 style={ui.h2}>Announcements sent</h2>
        {!sent ? <p style={ui.muted}>Loading…</p> : sent.length === 0 ? <p style={ui.muted}>None yet.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}><thead><tr>{["Sent", "Announcement", "Recipients", "Read"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{sent.map((s, i) => <tr key={i}><td style={ui.td}>{when(s.sentAt)}</td><td style={ui.td}><b>{s.title}</b><br /><span style={{ ...ui.muted, whiteSpace: "pre-line" }}>{s.body}</span></td><td style={ui.td}>{s.recipients}</td><td style={ui.td}>{s.read}</td></tr>)}</tbody></table>
        )}
      </div>
    </Page>
  );
}
