"use client";
import Link from "next/link";
import { money } from "../../lib/api";
import { useSite } from "../../lib/site";

const FEATURES = [
  { ico: "🎓", t: "Structured training", d: "Live and recorded classes on fares, GDS basics, ticketing rules, reissue and refunds — scheduled by our mentors." },
  { ico: "📚", t: "Study materials", d: "Notes, guides and practice assignments for every course, available any time on your phone." },
  { ico: "✈️", t: "Ticketing support", d: "Send your customer's booking request; the ZAMRA ticketing desk checks the best fare and issues the ticket." },
  { ico: "🗂️", t: "Customer management", d: "Keep your customers, travel plans, passengers and follow-ups in one place." },
  { ico: "🖼️", t: "Daily fare posters", d: "Fresh fare posters and marketing creatives every day to share on WhatsApp and social media." },
  { ico: "⭐", t: "Star ranking", d: "Grow from Starter to 4 Star as your training, accuracy and business grow — and unlock direct booking access." },
];

export default function HomePage() {
  const { site } = useSite();
  const s = site?.settings;
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <div>
            <div className="eyebrow" style={{ color: "#F5A524" }}>By ZAMRA TRAVELS</div>
            <h1>{s?.tagline ?? "Learn flight ticketing. Start your own freelance ticketing business."}</h1>
            <p className="lead">Not just an online course: training, practical ticketing, support for every customer booking and the tools to grow your business — all in one place.</p>
            <div className="row" style={{ marginTop: 22 }}>
              <Link className="btn accent" href="/register">Register as a freelancer</Link>
              <Link className="btn ghost" href="/courses">View courses</Link>
            </div>
          </div>
          <div className="pillars">
            <div className="pillar"><b>Freelancer Training</b><span>Courses, classes & mentors</span></div>
            <div className="pillar"><b>Ticketing Support</b><span>ZAMRA desk books for you</span></div>
            <div className="pillar"><b>Booking Management</b><span>Requests, history & customers</span></div>
            <div className="pillar"><b>Business Growth</b><span>Posters, ranking & direct access</span></div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <div className="eyebrow">What you get</div>
          <h2 style={{ fontSize: 26 }}>Everything a freelance ticketing professional needs</h2>
          <div className="grid-3" style={{ marginTop: 18 }}>
            {FEATURES.map((f) => <div key={f.t} className="feature"><div className="ico">{f.ico}</div><h3>{f.t}</h3><p className="muted small" style={{ margin: 0 }}>{f.d}</p></div>)}
          </div>
        </div>
      </section>

      <section className="section alt">
        <div className="wrap grid-2" style={{ alignItems: "start" }}>
          <div>
            <div className="eyebrow">How it works</div>
            <h2 style={{ fontSize: 26 }}>From registration to your first ticket</h2>
            <p className="muted">Two ways to book for your customers as you grow.</p>
            <div className="card" style={{ marginTop: 12 }}>
              <h3>Mode 1 — Central ZAMRA booking</h3>
              <p className="small muted">Submit the customer details. The ZAMRA team checks the fare and handles the booking and ticket issuance.</p>
              <h3>Mode 2 — Authorised freelancer booking</h3>
              <p className="small muted" style={{ margin: 0 }}>Freelancers who meet the criteria and are approved by ZAMRA get direct access to the booking portal.</p>
            </div>
          </div>
          <ol className="steps" style={{ padding: 0, margin: 0 }}>
            <li><b>Register</b><div className="small muted">Get your unique Freelancer ID instantly.</div></li>
            <li><b>Choose a course & pay</b><div className="small muted">Pay by UPI / bank, enter the transaction ID and upload the screenshot.</div></li>
            <li><b>Learn</b><div className="small muted">Classes open as soon as we verify your payment. Reminders come on WhatsApp.</div></li>
            <li><b>Serve customers</b><div className="small muted">Send booking requests, track status and keep your customer list.</div></li>
            <li><b>Grow</b><div className="small muted">Share daily fare posters, climb the star ranking, unlock direct booking.</div></li>
          </ol>
        </div>
      </section>

      <section className="section">
        <div className="wrap">
          <div className="row between">
            <div><div className="eyebrow">Courses</div><h2 style={{ fontSize: 26, margin: 0 }}>Start learning</h2></div>
            <Link href="/courses" className="btn ghost sm">All courses →</Link>
          </div>
          <div className="grid-3" style={{ marginTop: 18 }}>
            {!site ? <p className="muted">Loading…</p> : site.courses.length === 0 ? <p className="muted">New batches will be announced soon. <Link href="/contact">Contact us</Link> to reserve your seat.</p> :
              site.courses.slice(0, 3).map((c) => (
                <Link key={c.id} href={`/courses/${c.slug}`} className="course-card">
                  <div className="row between"><span className="badge info">{c.level ?? "Course"}</span>{c.duration && <span className="tiny muted">{c.duration}</span>}</div>
                  <h3 style={{ marginTop: 10 }}>{c.title}</h3>
                  <p className="small muted">{c.summary}</p>
                  <div className="price" style={{ marginTop: "auto" }}>{c.price > 0 ? money(c.price, c.currency) : "Free"}</div>
                </Link>
              ))}
          </div>
        </div>
      </section>

      <section className="section alt">
        <div className="wrap center">
          <h2 style={{ fontSize: 26 }}>Ready to start your ticketing business?</h2>
          <p className="muted">Join {site?.freelancers ? `${site.freelancers}+ freelancers` : "ZAMRA B2F"} today.</p>
          <div className="row" style={{ justifyContent: "center" }}>
            <Link className="btn accent" href="/register">Register now</Link>
            <Link className="btn ghost" href="/contact">Talk to us</Link>
          </div>
        </div>
      </section>
    </>
  );
}
