"use client";
// Admin → ZAMRA B2F → Courses & classes: courses, scheduled classes, assignments (with review), study materials.
import { useCallback, useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import { ENROL_STATUS, Field, Modal, Page, Pill, b2fApi, b2fForm, fromLocalInput, input, openAdminFile, toLocalInput, when } from "../../../../lib/b2f";

type Course = { id: string; slug: string; title: string; summary: string | null; description: string | null; level: string | null; duration: string | null; price: number; currency: string;
  highlights: string[] | null; mentorId: string | null; isPublished: boolean; sortOrder: number; classes?: number; students?: Record<string, number> };

export default function CoursesPage() {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [edit, setEdit] = useState<Partial<Course> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => { b2fApi<{ courses: Course[] }>("/courses").then((r) => setCourses(r.courses)).catch((e) => setError(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <Page title="Courses & classes" sub="Create courses, schedule live classes, add recordings, assignments and study materials. Students get WhatsApp reminders automatically."
      actions={<button style={ui.btn} onClick={() => setEdit({ isPublished: false, price: 0, currency: "INR" })}>+ New course</button>}>
      {error && <div style={ui.err}>{error}</div>}
      {!courses ? <p style={ui.muted}>Loading…</p> : courses.length === 0 ? <div style={ui.card}><p style={ui.muted}>No courses yet. Create your first course.</p></div> : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 12 }}>
          {courses.map((c) => (
            <div key={c.id} style={{ ...ui.card, marginBottom: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><h2 style={{ ...ui.h2, margin: 0 }}>{c.title}</h2><Pill text={c.isPublished ? "Published" : "Draft"} color={c.isPublished ? "#4ade80" : "#94a3b8"} /></div>
              <p style={{ ...ui.muted, margin: "6px 0" }}>{c.summary}</p>
              <div style={ui.text}>{money(c.price, c.currency)} · {c.classes} class(es) · {c.students?.ACTIVE ?? 0} active student(s){c.students?.PAYMENT_SUBMITTED ? ` · ${c.students.PAYMENT_SUBMITTED} payment(s) to verify` : ""}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}><button style={ui.btn} onClick={() => setOpen(c.id)}>Classes & materials</button><button style={ui.ghost} onClick={() => setEdit(c)}>Edit details</button></div>
            </div>
          ))}
        </div>
      )}
      <GeneralMaterials />
      {edit && <CourseForm c={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {open && <CourseManager id={open} onClose={() => { setOpen(null); load(); }} />}
    </Page>
  );
}

function CourseForm({ c, onClose, onSaved }: { c: Partial<Course>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...c, highlightsText: (c.highlights ?? []).join("\n") });
  const [mentors, setMentors] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  useEffect(() => { b2fApi("/mentors").then((r) => setMentors(r.mentors)).catch(() => {}); }, []);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  async function save() {
    setError("");
    const body = { title: f.title, slug: f.slug, summary: f.summary, description: f.description, level: f.level, duration: f.duration, price: f.price, currency: f.currency,
      highlights: f.highlightsText, mentorId: f.mentorId ?? "", isPublished: f.isPublished, sortOrder: f.sortOrder };
    try { if (c.id) await b2fApi(`/courses/${c.id}`, "PATCH", body); else await b2fApi("/courses", "POST", body); onSaved(); } catch (e) { setError((e as Error).message); }
  }
  async function remove() {
    if (!c.id || !confirm("Delete this course with its classes and assignments?")) return;
    try { await b2fApi(`/courses/${c.id}`, "DELETE"); onSaved(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <Modal title={c.id ? "Edit course" : "New course"} onClose={onClose}>
      {error && <div style={ui.err}>{error}</div>}
      <div style={{ display: "grid", gap: 10 }}>
        <Field label="Title"><input style={input} value={f.title ?? ""} onChange={set("title")} /></Field>
        <Field label="Web address (slug) — b2f.zamrabooking.com/courses/…"><input style={input} value={f.slug ?? ""} onChange={set("slug")} placeholder="made from the title if empty" /></Field>
        <Field label="Short summary"><input style={input} value={f.summary ?? ""} onChange={set("summary")} /></Field>
        <Field label="Description"><textarea style={{ ...input, minHeight: 100 }} value={f.description ?? ""} onChange={set("description")} /></Field>
        <Field label="What they will learn (one per line)"><textarea style={{ ...input, minHeight: 80 }} value={f.highlightsText} onChange={set("highlightsText")} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
          <Field label="Fee"><input type="number" min={0} style={input} value={f.price ?? 0} onChange={set("price")} /></Field>
          <Field label="Currency"><input style={input} value={f.currency ?? "INR"} onChange={set("currency")} /></Field>
          <Field label="Level"><input style={input} value={f.level ?? ""} onChange={set("level")} placeholder="Beginner" /></Field>
          <Field label="Duration"><input style={input} value={f.duration ?? ""} onChange={set("duration")} placeholder="6 weeks" /></Field>
          <Field label="Order"><input type="number" style={input} value={f.sortOrder ?? 0} onChange={set("sortOrder")} /></Field>
          <Field label="Mentor"><select style={input} value={f.mentorId ?? ""} onChange={set("mentorId")}><option value="">—</option>{mentors.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        </div>
        <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={!!f.isPublished} onChange={(e) => setF({ ...f, isPublished: e.target.checked })} /> Published (shown on the website and open for enrolment)</label>
        <div style={{ display: "flex", justifyContent: "space-between" }}><button style={ui.btn} onClick={save}>Save</button>{c.id && <button style={ui.ghost} onClick={remove}>Delete</button>}</div>
      </div>
    </Modal>
  );
}

function CourseManager({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [tab, setTab] = useState<"classes" | "assignments" | "materials" | "students">("classes");
  const [klass, setKlass] = useState<any | null>(null);
  const [assign, setAssign] = useState<any | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = useCallback(() => { b2fApi(`/courses/${id}`).then(setD).catch((e) => setMsg({ err: e.message })); }, [id]);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setMsg({}); try { await fn(); setMsg({ ok }); load(); } catch (e) { setMsg({ err: (e as Error).message }); } };
  if (!d) return <Modal title="Course" onClose={onClose}><p style={ui.muted}>{msg.err ?? "Loading…"}</p></Modal>;
  return (
    <Modal title={d.course.title} onClose={onClose} width={980}>
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
        {([["classes", `Classes (${d.classes.length})`], ["assignments", `Assignments (${d.assignments.length})`], ["materials", `Study materials (${d.materials.length})`], ["students", `Students (${d.students.length})`]] as const)
          .map(([k, l]) => <button key={k} style={ui.chip(tab === k)} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === "classes" && <>
        <button style={ui.btn} onClick={() => setKlass({ kind: "LIVE", durationMin: 60, notify: true })}>+ Schedule class</button>
        <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 10 }}><tbody>{d.classes.map((k: any) => (
          <tr key={k.id}><td style={ui.td}><b>{k.title}</b><br /><span style={ui.muted}>{k.kind === "RECORDED" ? "Recorded" : `${when(k.scheduledAt)} · ${k.durationMin} min`}{k.reminderDayAt ? " · reminder sent" : ""}</span></td>
            <td style={ui.td}>{k.meetingUrl && <a href={k.meetingUrl} target="_blank" rel="noreferrer" style={{ color: "#60a5fa" }}>Meeting link</a>} {k.videoUrl && <a href={k.videoUrl} target="_blank" rel="noreferrer" style={{ color: "#60a5fa" }}>Recording</a>}</td>
            <td style={ui.td}><button style={ui.ghost} onClick={() => setKlass({ ...k, scheduledAt: toLocalInput(k.scheduledAt) })}>Edit</button> <button style={ui.ghost} onClick={() => confirm("Delete this class?") && run(() => b2fApi(`/classes/${k.id}`, "DELETE"), "Class deleted.")}>Delete</button></td></tr>
        ))}</tbody></table>
      </>}
      {tab === "assignments" && <>
        <button style={ui.btn} onClick={() => setAssign({ maxScore: 10 })}>+ New assignment</button>
        {d.assignments.map((a: any) => {
          const subs = d.submissions.filter((s: any) => s.assignmentId === a.id);
          return (
            <div key={a.id} style={{ ...ui.card, background: "#0f172a", marginTop: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><b style={ui.text}>{a.title}</b><span style={ui.muted}>Due {when(a.dueAt)} · max {a.maxScore}</span></div>
              {a.instructions && <p style={{ ...ui.muted, whiteSpace: "pre-line" }}>{a.instructions}</p>}
              <div style={{ display: "flex", gap: 6, margin: "6px 0" }}><button style={ui.ghost} onClick={() => setAssign({ ...a, dueAt: toLocalInput(a.dueAt) })}>Edit</button><button style={ui.ghost} onClick={() => confirm("Delete this assignment and its submissions?") && run(() => b2fApi(`/assignments/${a.id}`, "DELETE"), "Deleted.")}>Delete</button></div>
              {subs.length === 0 ? <p style={ui.muted}>No submissions yet.</p> : subs.map((s: any) => <Submission key={s.id} s={s} max={a.maxScore} onDone={(ok) => { setMsg({ ok }); load(); }} />)}
            </div>
          );
        })}
      </>}
      {tab === "materials" && <MaterialUpload courseId={id} items={d.materials} onChange={load} />}
      {tab === "students" && <table style={{ width: "100%", borderCollapse: "collapse" }}><thead><tr>{["Freelancer", "Status", "Progress", "Enrolled"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
        <tbody>{d.students.map((s: any) => <tr key={s.enrollmentId}><td style={ui.td}><b>{s.freelancer.code}</b> {s.freelancer.name}<br /><span style={ui.muted}>{s.freelancer.phone}</span></td>
          <td style={ui.td}><Pill text={ENROL_STATUS[s.status]?.[0] ?? s.status} color={ENROL_STATUS[s.status]?.[1] ?? "#94a3b8"} /></td>
          <td style={ui.td}>{s.completed}/{d.classes.length}{s.completedAt ? " ✅" : ""}</td><td style={ui.td}>{when(s.createdAt)}</td></tr>)}</tbody></table>}
      {klass && (
        <Modal title={klass.id ? "Edit class" : "Schedule class"} onClose={() => setKlass(null)}>
          <div style={{ display: "grid", gap: 10 }}>
            <Field label="Title"><input style={input} value={klass.title ?? ""} onChange={(e) => setKlass({ ...klass, title: e.target.value })} /></Field>
            <Field label="Type"><select style={input} value={klass.kind} onChange={(e) => setKlass({ ...klass, kind: e.target.value })}><option value="LIVE">Live class</option><option value="RECORDED">Recorded class</option></select></Field>
            {klass.kind === "LIVE" && <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
              <Field label="Date & time (your time zone)"><input type="datetime-local" style={input} value={klass.scheduledAt ?? ""} onChange={(e) => setKlass({ ...klass, scheduledAt: e.target.value })} /></Field>
              <Field label="Minutes"><input type="number" style={input} value={klass.durationMin} onChange={(e) => setKlass({ ...klass, durationMin: e.target.value })} /></Field></div>}
            {klass.kind === "LIVE" && <Field label="Meeting link (Google Meet / Zoom)"><input style={input} value={klass.meetingUrl ?? ""} onChange={(e) => setKlass({ ...klass, meetingUrl: e.target.value })} /></Field>}
            <Field label="Recording / video link"><input style={input} value={klass.videoUrl ?? ""} onChange={(e) => setKlass({ ...klass, videoUrl: e.target.value })} /></Field>
            <Field label="Description"><textarea style={{ ...input, minHeight: 70 }} value={klass.description ?? ""} onChange={(e) => setKlass({ ...klass, description: e.target.value })} /></Field>
            <Field label="Order"><input type="number" style={input} value={klass.sortOrder ?? 0} onChange={(e) => setKlass({ ...klass, sortOrder: e.target.value })} /></Field>
            {!klass.id && klass.kind === "LIVE" && <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={klass.notify !== false} onChange={(e) => setKlass({ ...klass, notify: e.target.checked })} /> Tell enrolled students now (reminders are sent anyway)</label>}
            <button style={ui.btn} onClick={() => {
              const body = { ...klass, scheduledAt: klass.kind === "LIVE" ? fromLocalInput(klass.scheduledAt) : null };
              run(() => (klass.id ? b2fApi(`/classes/${klass.id}`, "PATCH", body) : b2fApi(`/courses/${id}/classes`, "POST", body)), "Class saved.").then(() => setKlass(null));
            }}>Save class</button>
          </div>
        </Modal>
      )}
      {assign && (
        <Modal title={assign.id ? "Edit assignment" : "New assignment"} onClose={() => setAssign(null)}>
          <div style={{ display: "grid", gap: 10 }}>
            <Field label="Title"><input style={input} value={assign.title ?? ""} onChange={(e) => setAssign({ ...assign, title: e.target.value })} /></Field>
            <Field label="Instructions"><textarea style={{ ...input, minHeight: 100 }} value={assign.instructions ?? ""} onChange={(e) => setAssign({ ...assign, instructions: e.target.value })} /></Field>
            <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
              <Field label="Due"><input type="datetime-local" style={input} value={assign.dueAt ?? ""} onChange={(e) => setAssign({ ...assign, dueAt: e.target.value })} /></Field>
              <Field label="Max score"><input type="number" style={input} value={assign.maxScore} onChange={(e) => setAssign({ ...assign, maxScore: e.target.value })} /></Field>
            </div>
            <button style={ui.btn} onClick={() => {
              const body = { title: assign.title, instructions: assign.instructions, dueAt: fromLocalInput(assign.dueAt), maxScore: assign.maxScore };
              run(() => (assign.id ? b2fApi(`/assignments/${assign.id}`, "PATCH", body) : b2fApi(`/courses/${id}/assignments`, "POST", body)), "Assignment saved.").then(() => setAssign(null));
            }}>Save assignment</button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function Submission({ s, max, onDone }: { s: any; max: number; onDone: (ok: string) => void }) {
  const [score, setScore] = useState(s.score ?? "");
  const [feedback, setFeedback] = useState(s.feedback ?? "");
  const [err, setErr] = useState("");
  return (
    <div style={{ borderTop: "1px solid #1f2a3c", padding: "8px 0" }}>
      <div style={ui.text}><b>{s.freelancer}</b> <span style={ui.muted}>· {when(s.submittedAt)}</span> {s.status === "REVIEWED" && <Pill text={`${s.score}/${max}`} color="#4ade80" />}</div>
      {s.answer && <div style={{ ...ui.muted, whiteSpace: "pre-line", color: "#cbd5e1" }}>{s.answer}</div>}
      {s.link && <a href={s.link} target="_blank" rel="noreferrer" style={{ color: "#60a5fa", fontSize: 13 }}>{s.link}</a>}
      {err && <div style={ui.err}>{err}</div>}
      <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
        <input type="number" min={0} max={max} style={{ ...ui.input, width: 80 }} placeholder="Score" value={score} onChange={(e) => setScore(e.target.value)} />
        <input style={{ ...ui.input, flex: 1, minWidth: 180 }} placeholder="Feedback" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
        <button style={ui.btn} onClick={() => b2fApi(`/submissions/${s.id}/review`, "POST", { score, feedback }).then(() => onDone("Review saved — the freelancer was notified.")).catch((e) => setErr(e.message))}>{s.status === "REVIEWED" ? "Update" : "Save review"}</button>
      </div>
    </div>
  );
}

function MaterialUpload({ courseId, items, onChange }: { courseId: string | null; items: any[]; onChange: () => void }) {
  const [f, setF] = useState({ title: "", kind: "PDF", url: "" });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  async function upload() {
    setBusy(true); setMsg({});
    const fd = new FormData(); fd.set("title", f.title); fd.set("kind", f.kind); fd.set("url", f.url); fd.set("courseId", courseId ?? ""); if (file) fd.set("file", file);
    try { await b2fForm("/materials", fd); setMsg({ ok: "Added." }); setF({ title: "", kind: "PDF", url: "" }); setFile(null); onChange(); } catch (e) { setMsg({ err: (e as Error).message }); } finally { setBusy(false); }
  }
  return (
    <>
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, alignItems: "end" }}>
        <Field label="Title"><input style={input} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Type"><select style={input} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{["PDF", "DOC", "VIDEO", "LINK", "IMAGE"].map((k) => <option key={k}>{k}</option>)}</select></Field>
        <Field label="File (up to 50 MB)"><input type="file" style={input} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field label="…or link"><input style={input} placeholder="https://" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
        <button style={ui.btn} disabled={busy || !f.title} onClick={upload}>{busy ? "Uploading…" : "Add material"}</button>
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 10 }}><tbody>{items.map((m) => (
        <tr key={m.id}><td style={ui.td}><b>{m.title}</b> <span style={ui.muted}>{m.kind}{m.course !== undefined ? ` · ${m.course ?? "All freelancers"}` : ""}</span></td>
          <td style={ui.td}>{m.fileKey ? <button style={ui.ghost} onClick={() => openAdminFile(`/api/admin/b2f/materials/${m.id}/file`)}>Open</button> : m.url && <a href={m.url} target="_blank" rel="noreferrer" style={{ color: "#60a5fa" }}>Open link</a>}</td>
          <td style={ui.td}><button style={ui.ghost} onClick={() => confirm("Delete this material?") && b2fApi(`/materials/${m.id}`, "DELETE").then(onChange)}>Delete</button></td></tr>
      ))}</tbody></table>
    </>
  );
}

function GeneralMaterials() {
  const [items, setItems] = useState<any[] | null>(null);
  const load = useCallback(() => { b2fApi("/materials?courseId=general").then((r) => setItems(r.materials)).catch(() => setItems([])); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <div style={{ ...ui.card, marginTop: 16 }}>
      <h2 style={ui.h2}>General study materials</h2>
      <p style={ui.muted}>Shown to every active freelancer, whatever their course (fare rules, airline policies, how-to guides).</p>
      {items && <MaterialUpload courseId={null} items={items} onChange={load} />}
    </div>
  );
}
