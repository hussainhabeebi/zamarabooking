"use client";
import Link from "next/link";
import { useSite } from "../../../lib/site";

export default function AboutPage() {
  const { site } = useSite();
  const s = site?.settings;
  return (
    <section className="section">
      <div className="wrap" style={{ maxWidth: 900 }}>
        <div className="eyebrow">About</div>
        <h1 style={{ fontSize: 32 }}>About {s?.siteName ?? "ZAMRA B2F"}</h1>
        {(s?.about ?? "").split(/\n+/).filter(Boolean).map((p, i) => <p key={i} style={{ fontSize: 17 }}>{p}</p>)}
        <div className="grid-2" style={{ marginTop: 22 }}>
          <div className="card"><h3>Our objective</h3><p className="muted small" style={{ margin: 0 }}>Freelancer Training + Ticketing Support + Booking Management + Business Growth — one platform from registration to running your own ticketing business.</p></div>
          <div className="card"><h3>Who it is for</h3><p className="muted small" style={{ margin: 0 }}>Anyone who wants to learn flight ticketing and earn as a freelancer: students, home-makers, travel enthusiasts and working professionals.</p></div>
        </div>
        {site && site.mentors.length > 0 && (
          <>
            <h2 style={{ marginTop: 30 }}>Our mentors</h2>
            <div className="grid-3">{site.mentors.map((m) => (
              <div key={m.id} className="card"><h3>{m.name}</h3>{m.expertise && <div className="badge gold">{m.expertise}</div>}{m.bio && <p className="small muted" style={{ marginTop: 8 }}>{m.bio}</p>}</div>
            ))}</div>
          </>
        )}
        <h2 style={{ marginTop: 30 }}>Star ranking</h2>
        <p className="muted">Freelancers are ranked on training completion, ticketing knowledge, booking accuracy, customer service and business performance.</p>
        <div className="row">{(site?.starLevels ?? [{ key: "STARTER", label: "Starter" }, { key: "STAR1", label: "1 Star" }, { key: "STAR2", label: "2 Star" }, { key: "STAR3", label: "3 Star" }, { key: "STAR4", label: "4 Star" }]).map((l) => <span key={l.key} className="badge gold">⭐ {l.label}</span>)}</div>
        <div className="row" style={{ marginTop: 26 }}><Link className="btn accent" href="/register">Become a freelancer</Link><Link className="btn ghost" href="/courses">See courses</Link></div>
      </div>
    </section>
  );
}
