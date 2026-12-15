"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, fmtDateTime, getToken, money } from "../../../../lib/api";
import type { Course } from "../../../../lib/site";

type Detail = { course: Course; classes: { id: string; title: string; kind: string; scheduledAt: string | null; durationMin: number }[]; mentor: { name: string; expertise: string | null; bio: string | null } | null };

export default function CourseDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    setSignedIn(!!getToken());
    api<Detail>(`/api/b2f/public/courses/${encodeURIComponent(slug)}`, { auth: false }).then(setD).catch((e) => setError(e.message));
  }, [slug]);
  if (error) return <section className="section"><div className="wrap"><div className="banner bad">{error}</div><Link href="/courses">← All courses</Link></div></section>;
  if (!d) return <section className="section"><div className="wrap muted">Loading…</div></section>;
  const c = d.course;
  return (
    <section className="section">
      <div className="wrap grid-2" style={{ alignItems: "start" }}>
        <div>
          <Link href="/courses" className="small">← All courses</Link>
          <h1 style={{ fontSize: 30, marginTop: 10 }}>{c.title}</h1>
          <div className="row" style={{ margin: "8px 0 14px" }}>{c.level && <span className="badge info">{c.level}</span>}{c.duration && <span className="badge">{c.duration}</span>}</div>
          {c.summary && <p style={{ fontSize: 17 }}>{c.summary}</p>}
          {(c.description ?? "").split(/\n+/).filter(Boolean).map((p, i) => <p key={i} className="muted">{p}</p>)}
          {c.highlights.length > 0 && <><h3>What you will learn</h3><ul>{c.highlights.map((h) => <li key={h}>{h}</li>)}</ul></>}
          {d.classes.length > 0 && (
            <div className="card" style={{ marginTop: 16 }}>
              <h3>Classes ({d.classes.length})</h3>
              <ul className="list">{d.classes.map((k) => <li key={k.id} className="row between"><span>{k.title}</span><span className="tiny muted">{k.kind === "RECORDED" ? "Recorded" : k.scheduledAt ? fmtDateTime(k.scheduledAt) : "Live"}</span></li>)}</ul>
            </div>
          )}
        </div>
        <div className="card pad-lg" style={{ position: "sticky", top: 80 }}>
          <div className="muted small">Course fee</div>
          <div style={{ fontSize: 32, fontWeight: 800, color: "var(--primary)" }}>{c.price > 0 ? money(c.price, c.currency) : "Free"}</div>
          <p className="small muted">Pay by UPI or bank transfer after you register. Upload the screenshot; access opens after verification.</p>
          <Link className="btn accent block" href={signedIn ? "/app/courses" : `/register?course=${c.slug}`}>{signedIn ? "Enrol from my dashboard" : "Register & enrol"}</Link>
          {d.mentor && <div style={{ marginTop: 18 }}><div className="tiny muted">Mentor</div><b>{d.mentor.name}</b>{d.mentor.expertise && <div className="small muted">{d.mentor.expertise}</div>}</div>}
        </div>
      </div>
    </section>
  );
}
