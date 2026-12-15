"use client";
// Admin → ZAMRA B2F → Freelancers: registration management (approve / suspend), star ranking, mentor, mode 2 access.
import { useCallback, useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import {
  ENROL_STATUS, FREELANCER_STATUS, Field, LEVELS, MODE_LABEL, Modal, Page, Pager, Pill, SCORE_LABEL, b2fApi, day, input, levelLabel, when,
} from "../../../../lib/b2f";

type Scores = Record<string, number>;
type F = { id: string; freelancerCode: string; name: string; phone: string; email: string | null; city: string | null; state: string | null; experience: string | null;
  status: string; starLevel: string; starLabel: string; scores: Scores; overall: number; bookingMode: string; mentorId: string | null; adminNote: string | null; lastLoginAt: string | null; createdAt: string };

export default function FreelancersPage() {
  const [filters, setFilters] = useState({ status: "", level: "", mode: "", q: "" });
  const [page, setPage] = useState(1);
  const [d, setD] = useState<{ freelancers: F[]; total: number; pageSize: number; counts: Record<string, number> } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [recalc, setRecalc] = useState<any[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page) });
    Object.entries(filters).forEach(([k, v]) => v.trim() && p.set(k, v.trim()));
    b2fApi(`/freelancers?${p}`).then(setD).catch((e) => setError(e.message));
  }, [filters, page]);
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("status")) setFilters((f) => ({ ...f, status: sp.get("status")! }));
    if (sp.get("open")) setOpen(sp.get("open"));
  }, []);
  useEffect(() => { load(); }, [filters.status, filters.level, filters.mode, page]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runRecalc(apply: boolean) {
    try { const r = await b2fApi<{ results: any[] }>("/rankings/recalculate", "POST", { apply }); setRecalc(r.results); if (apply) load(); } catch (e) { setError((e as Error).message); }
  }
  const all = Object.values(d?.counts ?? {}).reduce((a, b) => a + b, 0);
  return (
    <Page title="Freelancers & ranking" sub="Registrations, account status, star ranking, mentors and direct booking access (mode 2)."
      actions={<button style={ui.ghost} onClick={() => runRecalc(false)}>⭐ Suggest rankings</button>}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        <button style={ui.chip(filters.status === "")} onClick={() => { setFilters({ ...filters, status: "" }); setPage(1); }}>All ({all})</button>
        {Object.entries(FREELANCER_STATUS).map(([k, [l]]) => <button key={k} style={ui.chip(filters.status === k)} onClick={() => { setFilters({ ...filters, status: k }); setPage(1); }}>{l} ({d?.counts[k] ?? 0})</button>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }} style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <input style={{ ...ui.input, flex: 1, minWidth: 220 }} placeholder="ZB2F ID, name, mobile, email or city" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
        <select style={ui.input} value={filters.level} onChange={(e) => { setFilters({ ...filters, level: e.target.value }); setPage(1); }}><option value="">All levels</option>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select style={ui.input} value={filters.mode} onChange={(e) => { setFilters({ ...filters, mode: e.target.value }); setPage(1); }}><option value="">All booking modes</option>{Object.entries(MODE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <button style={ui.ghost}>Search</button>
      </form>
      {error && <div style={ui.err}>{error}</div>}
      <div style={{ ...ui.card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["ID", "Freelancer", "City", "Status", "Ranking", "Score", "Booking mode", "Joined"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>{!d ? <tr><td style={ui.td} colSpan={8}>Loading…</td></tr> : d.freelancers.length === 0 ? <tr><td style={ui.td} colSpan={8}><span style={ui.muted}>No freelancers match.</span></td></tr> : d.freelancers.map((f) => (
            <tr key={f.id} onClick={() => setOpen(f.id)} style={{ cursor: "pointer" }}>
              <td style={ui.td}><b>{f.freelancerCode}</b></td>
              <td style={ui.td}>{f.name}<br /><span style={ui.muted}>{f.phone}{f.email ? ` · ${f.email}` : ""}</span></td>
              <td style={ui.td}>{f.city ?? "—"}</td>
              <td style={ui.td}><Pill text={FREELANCER_STATUS[f.status]?.[0] ?? f.status} color={FREELANCER_STATUS[f.status]?.[1] ?? "#94a3b8"} /></td>
              <td style={ui.td}>⭐ {f.starLabel}</td>
              <td style={ui.td}>{f.overall}</td>
              <td style={ui.td}>{f.bookingMode === "DIRECT_REQUESTED" ? <Pill text="Mode 2 requested" color="#fbbf24" /> : MODE_LABEL[f.bookingMode]}</td>
              <td style={ui.td}>{day(f.createdAt)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {d && <Pager page={page} total={d.total} pageSize={d.pageSize} onPage={setPage} />}
      {open && <FreelancerModal id={open} onClose={() => setOpen(null)} onSaved={load} />}
      {recalc && (
        <Modal title="Suggested rankings" onClose={() => setRecalc(null)} width={900}>
          <p style={ui.muted}>Measured from classes completed, reviewed assignments, booking outcomes and tickets in the last 90 days. Customer service keeps the score you set. &quot;Save scores&quot; stores the measured scores; change levels one by one in each freelancer.</p>
          <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>{["Freelancer", ...Object.values(SCORE_LABEL), "Overall", "Current", "Suggested"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{recalc.map((r) => <tr key={r.id} onClick={() => { setRecalc(null); setOpen(r.id); }} style={{ cursor: "pointer" }}>
              <td style={ui.td}><b>{r.freelancerCode}</b> {r.name}</td>{Object.keys(SCORE_LABEL).map((k) => <td key={k} style={ui.td}>{r.scores[k]}</td>)}
              <td style={ui.td}><b>{r.overall}</b></td><td style={ui.td}>{levelLabel(r.current)}</td>
              <td style={ui.td}>{r.suggested !== r.current ? <Pill text={levelLabel(r.suggested)} color="#fbbf24" /> : levelLabel(r.suggested)}</td></tr>)}</tbody>
          </table></div>
          <button style={{ ...ui.btn, marginTop: 12 }} onClick={() => runRecalc(true)}>Save measured scores for everyone</button>
        </Modal>
      )}
    </Page>
  );
}

function FreelancerModal({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<any>(null);
  const [mentors, setMentors] = useState<{ id: string; name: string }[]>([]);
  const [courses, setCourses] = useState<{ id: string; title: string }[]>([]);
  const [form, setForm] = useState<{ starLevel: string; scores: Scores; mentorId: string; adminNote: string; rankNote: string; bookingMode: string }>({ starLevel: "STARTER", scores: {}, mentorId: "", adminNote: "", rankNote: "", bookingMode: "CENTRAL" });
  const [grant, setGrant] = useState("");
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = useCallback(() => b2fApi(`/freelancers/${id}`).then((r) => {
    setD(r);
    setForm({ starLevel: r.freelancer.starLevel, scores: r.freelancer.scores, mentorId: r.freelancer.mentorId ?? "", adminNote: r.freelancer.adminNote ?? "", rankNote: "", bookingMode: r.freelancer.bookingMode });
  }).catch((e) => setMsg({ err: e.message })), [id]);
  useEffect(() => {
    load();
    b2fApi("/mentors").then((r) => setMentors(r.mentors)).catch(() => {});
    b2fApi("/courses").then((r) => setCourses(r.courses)).catch(() => {});
  }, [load]);
  async function patch(body: Record<string, unknown>, ok: string) {
    setMsg({});
    try { await b2fApi(`/freelancers/${id}`, "PATCH", body); setMsg({ ok }); load(); onSaved(); } catch (e) { setMsg({ err: (e as Error).message }); }
  }
  async function resetPw() {
    if (!confirm("Set a temporary password and send it to the freelancer by WhatsApp / email?")) return;
    try { const r = await b2fApi(`/freelancers/${id}/reset-password`, "POST"); setMsg({ ok: `Temporary password: ${r.temporary} (also sent to the freelancer)` }); } catch (e) { setMsg({ err: (e as Error).message }); }
  }
  async function grantCourse() {
    if (!grant) return;
    try { await b2fApi("/enrollments", "POST", { freelancerId: id, courseId: grant }); setMsg({ ok: "Course access opened." }); setGrant(""); load(); } catch (e) { setMsg({ err: (e as Error).message }); }
  }
  if (!d) return <Modal title="Freelancer" onClose={onClose}><p style={ui.muted}>{msg.err ?? "Loading…"}</p></Modal>;
  const f = d.freelancer;
  const bk = d.bookings as Record<string, number>;
  return (
    <Modal title={`${f.freelancerCode} · ${f.name}`} onClose={onClose} width={900}>
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <Pill text={FREELANCER_STATUS[f.status]?.[0] ?? f.status} color={FREELANCER_STATUS[f.status]?.[1] ?? "#94a3b8"} />
        {f.status !== "ACTIVE" && <button style={ui.btn} onClick={() => patch({ status: "ACTIVE" }, "Account active — the freelancer was notified.")}>{f.status === "PENDING" ? "Approve registration" : "Activate"}</button>}
        {f.status === "PENDING" && <button style={ui.ghost} onClick={() => confirm("Reject this registration?") && patch({ status: "REJECTED" }, "Registration rejected.")}>Reject</button>}
        {f.status === "ACTIVE" && <button style={ui.ghost} onClick={() => confirm("Suspend this freelancer? They will not be able to sign in.") && patch({ status: "SUSPENDED" }, "Suspended.")}>Suspend</button>}
        <button style={ui.ghost} onClick={resetPw}>Reset password</button>
        <a style={{ ...ui.ghost, textDecoration: "none" }} href={`https://wa.me/${f.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
        <div style={{ ...ui.card, background: "#0f172a" }}>
          <h2 style={ui.h2}>Profile</h2>
          <div style={ui.text}>{f.phone}<br />{f.email ?? "No email"}<br />{[f.city, f.state].filter(Boolean).join(", ") || "—"}<br />{f.experience ?? ""}</div>
          <p style={{ ...ui.muted, marginTop: 8 }}>Joined {when(f.createdAt)} · last login {when(f.lastLoginAt)}</p>
          <p style={{ ...ui.text, marginTop: 8 }}>Booking requests: {Object.values(bk).reduce((a: number, b) => a + Number(b), 0)} · ticketed {bk.TICKETED ?? 0} · customers {d.customers}</p>
        </div>
        <div style={{ ...ui.card, background: "#0f172a" }}>
          <h2 style={ui.h2}>Booking mode</h2>
          <select style={input} value={form.bookingMode} onChange={(e) => setForm({ ...form, bookingMode: e.target.value })}>{Object.entries(MODE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {f.bookingMode === "DIRECT_REQUESTED" && <p style={{ ...ui.muted, color: "#fbbf24", marginTop: 6 }}>The freelancer applied for direct access.</p>}
          <p style={{ ...ui.muted, marginTop: 6 }}>Approving mode 2 shows the booking portal link on their dashboard. Create their portal login in Agents.</p>
          <button style={{ ...ui.btn, marginTop: 8 }} onClick={() => patch({ bookingMode: form.bookingMode }, "Booking mode saved.")}>Save mode</button>
          <h2 style={{ ...ui.h2, marginTop: 14 }}>Mentor</h2>
          <select style={input} value={form.mentorId} onChange={(e) => setForm({ ...form, mentorId: e.target.value })}><option value="">— None —</option>{mentors.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
          <button style={{ ...ui.ghost, marginTop: 8 }} onClick={() => patch({ mentorId: form.mentorId }, "Mentor saved.")}>Save mentor</button>
        </div>
      </div>
      <div style={{ ...ui.card, background: "#0f172a" }}>
        <h2 style={ui.h2}>Star ranking</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
          {Object.entries(SCORE_LABEL).map(([k, l]) => (
            <Field key={k} label={`${l} (measured ${d.measured[k]})`}><input type="number" min={0} max={100} style={input} value={form.scores[k] ?? 0} onChange={(e) => setForm({ ...form, scores: { ...form.scores, [k]: Number(e.target.value) } })} /></Field>
          ))}
          <Field label={`Level (suggested ${levelLabel(d.suggestedLevel)})`}><select style={input} value={form.starLevel} onChange={(e) => setForm({ ...form, starLevel: e.target.value })}>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          <input style={{ ...ui.input, flex: 1, minWidth: 200 }} placeholder="Note to the freelancer (optional)" value={form.rankNote} onChange={(e) => setForm({ ...form, rankNote: e.target.value })} />
          <button style={ui.ghost} onClick={() => setForm({ ...form, scores: { ...d.measured } })}>Use measured</button>
          <button style={ui.btn} onClick={() => patch({ scores: form.scores, starLevel: form.starLevel, rankNote: form.rankNote }, "Ranking saved.")}>Save ranking</button>
        </div>
        {d.rankHistory.length > 0 && <div style={{ marginTop: 10 }}>{d.rankHistory.slice(0, 5).map((h: any) => <div key={h.id} style={ui.muted}>{when(h.createdAt)} · {h.fromLabel && h.fromLabel !== h.toLabel ? `${h.fromLabel} → ${h.toLabel}` : `scores (${h.toLabel})`} · {h.by ?? "Admin"}{h.note ? ` · ${h.note}` : ""}</div>)}</div>}
      </div>
      <div style={{ ...ui.card, background: "#0f172a" }}>
        <h2 style={ui.h2}>Courses & payments</h2>
        {d.enrollments.length === 0 ? <p style={ui.muted}>Not enrolled.</p> : d.enrollments.map((e: any) => (
          <div key={e.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 0", borderBottom: "1px solid #1f2a3c", ...ui.text }}>
            <span>{e.title} · {e.completed} class(es) done{e.completedAt ? " · completed" : ""}</span><Pill text={ENROL_STATUS[e.status]?.[0] ?? e.status} color={ENROL_STATUS[e.status]?.[1] ?? "#94a3b8"} />
          </div>
        ))}
        {d.payments.map((p: any) => <div key={p.id} style={{ ...ui.muted, marginTop: 4 }}>{when(p.createdAt)} · {p.course} · {money(p.amount, p.currency)} · {p.transactionId} · {p.status}</div>)}
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <select style={{ ...ui.input, flex: 1 }} value={grant} onChange={(e) => setGrant(e.target.value)}><option value="">Open a course without payment…</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>
          <button style={ui.ghost} disabled={!grant} onClick={grantCourse}>Open access</button>
        </div>
      </div>
      <Field label="Internal note (staff only)"><textarea style={{ ...input, minHeight: 70 }} value={form.adminNote} onChange={(e) => setForm({ ...form, adminNote: e.target.value })} /></Field>
      <button style={{ ...ui.ghost, marginTop: 8 }} onClick={() => patch({ adminNote: form.adminNote }, "Note saved.")}>Save note</button>
    </Modal>
  );
}
