"use client";
import Link from "next/link";
import { money } from "../../../lib/api";
import { useSite } from "../../../lib/site";

export default function CoursesPage() {
  const { site, error } = useSite();
  return (
    <section className="section">
      <div className="wrap">
        <div className="eyebrow">Courses</div>
        <h1 style={{ fontSize: 32 }}>Flight ticketing courses</h1>
        <p className="muted">Register, choose your course and pay. Your classes open as soon as we verify your payment.</p>
        {error && <div className="banner bad">{error}</div>}
        <div className="grid-3" style={{ marginTop: 18 }}>
          {!site ? <p className="muted">Loading…</p> : site.courses.length === 0 ? <div className="card">No courses are open right now. <Link href="/contact">Contact us</Link> for the next batch.</div> :
            site.courses.map((c) => (
              <div key={c.id} className="course-card">
                <div className="row between"><span className="badge info">{c.level ?? "Course"}</span>{c.duration && <span className="tiny muted">{c.duration}</span>}</div>
                <h3 style={{ marginTop: 10 }}>{c.title}</h3>
                <p className="small muted">{c.summary}</p>
                {c.highlights.length > 0 && <ul>{c.highlights.slice(0, 5).map((h) => <li key={h}>{h}</li>)}</ul>}
                <div className="row between" style={{ marginTop: "auto" }}>
                  <div className="price">{c.price > 0 ? money(c.price, c.currency) : "Free"}</div>
                  <Link className="btn sm" href={`/courses/${c.slug}`}>Details</Link>
                </div>
              </div>
            ))}
        </div>
      </div>
    </section>
  );
}
