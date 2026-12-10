"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtDateTime, posterUrl } from "../../lib/api";
import { Stars, Status, type Profile } from "../../components/Shell";

type Dash = {
  profile: Profile;
  stats: { courses: { courseId: string; title: string; status: string }[]; openRequests: number; quoted: number; ticketed: number; customers: number; followUpsDue: number };
  upcoming: { id: string; courseId: string; title: string; scheduledAt: string; meetingUrl: string | null; durationMin: number }[];
  notifications: { id: string; title: string; body: string | null; link: string | null; readAt: string | null; createdAt: string }[];
  posters: { id: string; title: string }[];
};

export default function DashboardPage() {
  const [d, setD] = useState<Dash | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<Dash>("/api/b2f/dashboard").then(setD).catch((e) => setError(e.message)); }, []);
  if (error) return <div className="banner bad">{error}</div>;
  if (!d) return <p className="muted">Loading…</p>;
  const p = d.profile;
  const noCourse = d.stats.courses.length === 0;
  const due = d.stats.courses.filter((c) => c.status === "PENDING_PAYMENT");
  return (
    <>
      <div className="page-head">
        <div><h1>Hello, {p.name.split(" ")[0]} 👋</h1><p>Freelancer ID <b>{p.freelancerId}</b> · <Stars level={p.starLevel} /> {p.starLabel}</p></div>
        <Link className="btn accent" href="/app/bookings/new">+ New booking request</Link>
      </div>
      {noCourse && <div className="banner info">Start with a course: <Link href="/app/courses"><b>choose your course</b></Link>. Classes open once your payment is verified.</div>}
      {due.map((c) => <div key={c.courseId} className="banner warn">Payment pending for <b>{c.title}</b>. <Link href="/app/courses">Pay and upload the screenshot</Link>.</div>)}
      {d.stats.quoted > 0 && <div className="banner warn">{d.stats.quoted} fare quote{d.stats.quoted > 1 ? "s are" : " is"} waiting for your approval. <Link href="/app/bookings">Review now</Link>.</div>}
      {d.stats.followUpsDue > 0 && <div className="banner info">{d.stats.followUpsDue} customer follow-up{d.stats.followUpsDue > 1 ? "s" : ""} due. <Link href="/app/customers?followup=today">Open</Link>.</div>}

      <div className="stats-grid">
        <Link href="/app/bookings" className="stat" style={{ textDecoration: "none", color: "inherit" }}><div className="v">{d.stats.openRequests}</div><div className="l">Open booking requests</div></Link>
        <Link href="/app/history" className="stat" style={{ textDecoration: "none", color: "inherit" }}><div className="v">{d.stats.ticketed}</div><div className="l">Tickets issued</div></Link>
        <Link href="/app/customers" className="stat" style={{ textDecoration: "none", color: "inherit" }}><div className="v">{d.stats.customers}</div><div className="l">My customers</div></Link>
        <Link href="/app/ranking" className="stat" style={{ textDecoration: "none", color: "inherit" }}><div className="v">{p.overall}<span className="small muted">/100</span></div><div className="l">Ranking score</div></Link>
      </div>

      <div className="grid-2" style={{ marginTop: 14 }}>
        <div className="card">
          <div className="row between"><h2>Upcoming classes</h2><Link className="small" href="/app/courses">My courses →</Link></div>
          {d.upcoming.length === 0 ? <p className="muted small">No classes scheduled.</p> : (
            <ul className="list">{d.upcoming.map((k) => (
              <li key={k.id} className="row between">
                <div className="grow"><b>{k.title}</b><div className="small muted">{fmtDateTime(k.scheduledAt)} · {k.durationMin} min</div></div>
                {k.meetingUrl ? <a className="btn sm" href={k.meetingUrl} target="_blank" rel="noreferrer">Join</a> : <Link className="btn ghost sm" href={`/app/courses/${k.courseId}`}>Open</Link>}
              </li>
            ))}</ul>
          )}
          {d.stats.courses.length > 0 && <div className="row" style={{ marginTop: 8 }}>{d.stats.courses.map((c) => <span key={c.courseId} className="small">{c.title} <Status s={c.status} /></span>)}</div>}
        </div>
        <div className="card">
          <div className="row between"><h2>Notifications</h2><Link className="small" href="/app/notifications">All →</Link></div>
          {d.notifications.length === 0 ? <p className="muted small">Nothing yet.</p> : d.notifications.map((n) => (
            <Link key={n.id} href={n.link ?? "/app/notifications"} className={`notice ${n.readAt ? "" : "unread"}`}>
              <span className="dot" /><div><b className="small">{n.title}</b><div className="tiny muted">{fmtDateTime(n.createdAt)}</div></div>
            </Link>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <div className="row between"><h2>Today&apos;s fare posters</h2><Link className="small" href="/app/posters">All posters →</Link></div>
        {d.posters.length === 0 ? <p className="muted small">New fare posters will appear here.</p> : (
          <div className="grid-4">{d.posters.map((x) => <Link key={x.id} href="/app/posters" className="poster" style={{ textDecoration: "none", color: "inherit" }}><img src={posterUrl(x.id)} alt={x.title} loading="lazy" /><div className="b small"><b>{x.title}</b></div></Link>)}</div>
        )}
      </div>
    </>
  );
}
