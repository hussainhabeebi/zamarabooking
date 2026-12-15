"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, fmtDate, fmtDateTime } from "../../../../lib/api";
import Materials from "../../../../components/Materials";

type Klass = { id: string; title: string; description: string | null; kind: string; scheduledAt: string | null; durationMin: number; meetingUrl: string | null; videoUrl: string | null; completed: boolean };
type Material = { id: string; title: string; kind: string; url: string | null; fileName: string | null; hasFile: boolean };
type Assignment = { id: string; title: string; instructions: string | null; dueAt: string | null; maxScore: number;
  submission: { answer: string | null; link: string | null; status: string; score: number | null; feedback: string | null; submittedAt: string } | null };
type Data = { course: { id: string; title: string; summary: string | null }; completedAt: string | null; classes: Klass[]; materials: Material[]; assignments: Assignment[] };

export default function CoursePage() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [tab, setTab] = useState<"classes" | "materials" | "assignments">("classes");
  const load = useCallback(() => {
    api<Data>(`/api/b2f/my-courses/${id}`).then(setD).catch((e) => { setError(e.message); setLocked(!!(e.data as { locked?: boolean })?.locked); });
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function toggle(k: Klass) {
    await api(`/api/b2f/classes/${k.id}/complete`, { json: { completed: !k.completed } }).catch((e) => setError(e.message));
    load();
  }
  if (error) return <><div className="banner warn">{error}</div>{locked && <Link className="btn" href="/app/courses">Go to My Courses</Link>}</>;
  if (!d) return <p className="muted">Loading…</p>;
  const done = d.classes.filter((k) => k.completed).length;
  const pct = d.classes.length ? Math.round((done / d.classes.length) * 100) : 0;
  const now = Date.now();
  return (
    <>
      <Link href="/app/courses" className="small">← My Courses</Link>
      <div className="page-head" style={{ marginTop: 6 }}><div><h1>{d.course.title}</h1><p>{d.completedAt ? `Completed on ${fmtDate(d.completedAt)} 🎉` : `${done} of ${d.classes.length} classes completed`}</p></div></div>
      <div className="progress" style={{ marginBottom: 16 }}><div style={{ width: `${pct}%` }} /></div>
      <div className="tabs">
        <button className={`tab ${tab === "classes" ? "on" : ""}`} onClick={() => setTab("classes")}>Classes ({d.classes.length})</button>
        <button className={`tab ${tab === "materials" ? "on" : ""}`} onClick={() => setTab("materials")}>Study materials ({d.materials.length})</button>
        <button className={`tab ${tab === "assignments" ? "on" : ""}`} onClick={() => setTab("assignments")}>Assignments ({d.assignments.length})</button>
      </div>
      {tab === "classes" && (d.classes.length === 0 ? <div className="card empty">Classes will be scheduled soon. You will get a WhatsApp reminder.</div> :
        <div className="card"><ul className="list">{d.classes.map((k, i) => {
          const start = k.scheduledAt ? new Date(k.scheduledAt).getTime() : null;
          const live = start !== null && now >= start - 15 * 60_000 && now <= start + k.durationMin * 60_000;
          return (
            <li key={k.id}>
              <div className="row between">
                <div className="grow">
                  <b>{i + 1}. {k.title}</b> {k.completed && <span className="badge ok">Done</span>} {live && <span className="badge bad">Live now</span>}
                  <div className="small muted">{k.kind === "RECORDED" ? "Recorded class" : k.scheduledAt ? `${fmtDateTime(k.scheduledAt)} · ${k.durationMin} min` : "Time to be announced"}</div>
                  {k.description && <div className="small" style={{ marginTop: 4, whiteSpace: "pre-line" }}>{k.description}</div>}
                </div>
                <div className="row">
                  {k.meetingUrl && k.kind === "LIVE" && <a className={`btn sm ${live ? "accent" : "ghost"}`} href={k.meetingUrl} target="_blank" rel="noreferrer">Join class</a>}
                  {k.videoUrl && <a className="btn sm" href={k.videoUrl} target="_blank" rel="noreferrer">▶ Watch</a>}
                  <button className="btn ghost sm" onClick={() => toggle(k)}>{k.completed ? "Undo" : "Mark complete"}</button>
                </div>
              </div>
            </li>
          );
        })}</ul></div>)}
      {tab === "materials" && <Materials items={d.materials} onError={setError} />}
      {tab === "assignments" && (d.assignments.length === 0 ? <div className="card empty">No assignments yet.</div> : d.assignments.map((a) => <AssignmentCard key={a.id} a={a} onSaved={load} />))}
    </>
  );
}

function AssignmentCard({ a, onSaved }: { a: Assignment; onSaved: () => void }) {
  const [answer, setAnswer] = useState(a.submission?.answer ?? "");
  const [link, setLink] = useState(a.submission?.link ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const reviewed = a.submission?.status === "REVIEWED";
  const overdue = a.dueAt && new Date(a.dueAt).getTime() < Date.now();
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg({});
    try { await api(`/api/b2f/assignments/${a.id}/submit`, { json: { answer, link } }); setMsg({ ok: "Submitted." }); onSaved(); } catch (err) { setMsg({ err: (err as Error).message }); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <div className="row between"><h3 style={{ margin: 0 }}>{a.title}</h3>
        {reviewed ? <span className="badge ok">Score {a.submission!.score}/{a.maxScore}</span> : a.submission ? <span className="badge info">Submitted</span> : overdue ? <span className="badge bad">Overdue</span> : <span className="badge warn">To do</span>}</div>
      {a.dueAt && <div className="small muted">Due {fmtDateTime(a.dueAt)}</div>}
      {a.instructions && <p className="small" style={{ whiteSpace: "pre-line", marginTop: 8 }}>{a.instructions}</p>}
      {reviewed ? (<>{a.submission!.feedback && <div className="banner info small">Feedback: {a.submission!.feedback}</div>}<div className="small muted" style={{ whiteSpace: "pre-line" }}>{a.submission!.answer}</div></>) : (
        <form className="form" onSubmit={submit}>
          {msg.ok && <div className="banner ok">{msg.ok}</div>}{msg.err && <div className="banner bad">{msg.err}</div>}
          <label className="field">Your answer<textarea value={answer} onChange={(e) => setAnswer(e.target.value)} /></label>
          <label className="field">Link (optional — Google Drive, document)<input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" /></label>
          <button className="btn sm" disabled={busy}>{a.submission ? "Update submission" : "Submit"}</button>
        </form>
      )}
    </div>
  );
}
