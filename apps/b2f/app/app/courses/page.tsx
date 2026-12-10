"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { API, TENANT, api, fmtDate, getToken, money } from "../../../lib/api";
import { Status } from "../../../components/Shell";

type C = {
  id: string; slug: string; title: string; summary: string | null; level: string | null; duration: string | null; price: number; currency: string; highlights: string[];
  enrollment: { id: string; status: string; completed: number; completedAt: string | null } | null;
  lastPayment: { status: string; transactionId: string; reviewNote: string | null; createdAt: string } | null;
};
type Pay = { id: string; course: string; amount: number; currency: string; method: string | null; transactionId: string; status: string; reviewNote: string | null; createdAt: string };

export default function MyCoursesPage() {
  const [data, setData] = useState<{ courses: C[]; payment: { instructions: string; upiId: string } } | null>(null);
  const [payments, setPayments] = useState<Pay[]>([]);
  const [paying, setPaying] = useState<C | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api("/api/b2f/courses").then(setData).catch((e) => setError(e.message));
    api<{ payments: Pay[] }>("/api/b2f/payments").then((r) => setPayments(r.payments)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function enroll(c: C) {
    setError("");
    try {
      const r = await api<{ enrollmentId: string; status: string }>(`/api/b2f/courses/${c.id}/enroll`, { method: "POST" });
      if (r.status === "PENDING_PAYMENT") setPaying({ ...c, enrollment: { id: r.enrollmentId, status: r.status, completed: 0, completedAt: null } });
      load();
    } catch (e) { setError((e as Error).message); }
  }

  if (!data) return error ? <div className="banner bad">{error}</div> : <p className="muted">Loading…</p>;
  const mine = data.courses.filter((c) => c.enrollment);
  const others = data.courses.filter((c) => !c.enrollment);
  return (
    <>
      <div className="page-head"><div><h1>My Courses</h1><p>Enrol, pay and learn. Access opens after payment verification.</p></div></div>
      {error && <div className="banner bad">{error}</div>}
      {mine.length > 0 && <div className="grid-2">{mine.map((c) => {
        const e = c.enrollment!;
        return (
          <div key={c.id} className="card">
            <div className="row between"><h3 style={{ margin: 0 }}>{c.title}</h3><Status s={e.status} /></div>
            {e.status === "ACTIVE" && <><p className="small muted" style={{ marginTop: 6 }}>{e.completedAt ? `Completed on ${fmtDate(e.completedAt)} 🎉` : `${e.completed} class${e.completed === 1 ? "" : "es"} completed`}</p>
              <Link className="btn sm" href={`/app/courses/${c.id}`}>Open course</Link></>}
            {e.status === "PENDING_PAYMENT" && <>
              {c.lastPayment?.status === "REJECTED" && <div className="banner bad small" style={{ marginTop: 8 }}>Payment {c.lastPayment.transactionId} could not be verified: {c.lastPayment.reviewNote}</div>}
              <p className="small muted" style={{ marginTop: 6 }}>Course fee {money(c.price, c.currency)}</p>
              <button className="btn accent sm" onClick={() => setPaying(c)}>Pay & upload screenshot</button></>}
            {e.status === "PAYMENT_SUBMITTED" && <p className="small muted" style={{ marginTop: 6 }}>We received your payment (transaction {c.lastPayment?.transactionId}). You will be notified on WhatsApp once it is verified.</p>}
          </div>
        );
      })}</div>}

      <h2 style={{ marginTop: 22 }}>{mine.length ? "More courses" : "Choose a course"}</h2>
      {others.length === 0 ? <p className="muted small">No other courses right now.</p> : (
        <div className="grid-3">{others.map((c) => (
          <div key={c.id} className="course-card">
            <div className="row between"><span className="badge info">{c.level ?? "Course"}</span>{c.duration && <span className="tiny muted">{c.duration}</span>}</div>
            <h3 style={{ marginTop: 10 }}>{c.title}</h3>
            <p className="small muted">{c.summary}</p>
            {c.highlights.length > 0 && <ul>{c.highlights.slice(0, 4).map((h) => <li key={h}>{h}</li>)}</ul>}
            <div className="row between" style={{ marginTop: "auto" }}>
              <div className="price">{c.price > 0 ? money(c.price, c.currency) : "Free"}</div>
              <button className="btn sm" onClick={() => enroll(c)}>Enrol</button>
            </div>
          </div>
        ))}</div>
      )}

      {payments.length > 0 && (
        <div className="card" style={{ marginTop: 22 }}>
          <h2>My payments</h2>
          <div className="table-wrap"><table className="t"><thead><tr><th>Date</th><th>Course</th><th>Amount</th><th>Transaction ID</th><th>Status</th></tr></thead>
            <tbody>{payments.map((p) => <tr key={p.id}><td>{fmtDate(p.createdAt)}</td><td>{p.course}</td><td>{money(p.amount, p.currency)}</td><td>{p.transactionId}</td>
              <td><span className={`badge ${p.status === "APPROVED" ? "ok" : p.status === "REJECTED" ? "bad" : "info"}`}>{p.status === "SUBMITTED" ? "Being verified" : p.status === "APPROVED" ? "Approved" : "Rejected"}</span>{p.reviewNote && <div className="tiny muted">{p.reviewNote}</div>}</td></tr>)}</tbody></table></div>
        </div>
      )}
      {paying && <PayModal course={paying} info={data.payment} onClose={() => setPaying(null)} onDone={() => { setPaying(null); load(); }} />}
    </>
  );
}

function PayModal({ course, info, onClose, onDone }: { course: C; info: { instructions: string; upiId: string }; onClose: () => void; onDone: () => void }) {
  const [txn, setTxn] = useState("");
  const [method, setMethod] = useState("UPI");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const upiLink = info.upiId ? `upi://pay?pa=${encodeURIComponent(info.upiId)}&pn=${encodeURIComponent("ZAMRA TRAVELS")}&am=${course.price}&cu=INR&tn=${encodeURIComponent(course.title)}` : "";
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError("");
    if (!file) { setError("Please choose the payment screenshot."); return; }
    setBusy(true);
    const fd = new FormData();
    fd.set("enrollmentId", course.enrollment!.id); fd.set("transactionId", txn); fd.set("method", method); fd.set("screenshot", file);
    try {
      const res = await fetch(`${API}/api/b2f/payments`, { method: "POST", body: fd, headers: { "x-tenant-slug": TENANT, Authorization: `Bearer ${getToken()}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? `Upload failed (${res.status})`);
      onDone();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal form" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="row between"><h2 style={{ margin: 0 }}>Pay for {course.title}</h2><button type="button" className="btn ghost sm" onClick={onClose}>✕</button></div>
        <div className="card" style={{ background: "#f8fafc" }}>
          <div className="muted small">Amount</div><div style={{ fontSize: 26, fontWeight: 800 }}>{money(course.price, course.currency)}</div>
          {info.upiId && <div className="small" style={{ marginTop: 6 }}>UPI ID: <b>{info.upiId}</b></div>}
          <p className="small muted" style={{ whiteSpace: "pre-line", margin: "8px 0 0" }}>{info.instructions}</p>
          {upiLink && <a className="btn sm" style={{ marginTop: 10 }} href={upiLink}>Pay with a UPI app</a>}
        </div>
        {error && <div className="banner bad">{error}</div>}
        <label className="field">Paid by<select value={method} onChange={(e) => setMethod(e.target.value)}><option value="UPI">UPI</option><option value="BANK">Bank transfer</option><option value="CASH">Cash deposit</option><option value="OTHER">Other</option></select></label>
        <label className="field">Transaction ID / UTR<input required minLength={4} value={txn} onChange={(e) => setTxn(e.target.value)} placeholder="e.g. 431245678901" /></label>
        <label className="field">Payment screenshot (JPG, PNG or PDF, up to 5 MB)<input type="file" required accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <button className="btn accent" disabled={busy}>{busy ? "Uploading…" : "Submit payment"}</button>
      </form>
    </div>
  );
}
