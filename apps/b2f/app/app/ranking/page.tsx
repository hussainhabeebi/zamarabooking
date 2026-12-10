"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtDate } from "../../../lib/api";
import { Stars } from "../../../components/Shell";

type R = { starLevel: string; starLabel: string; overall: number; criteria: { key: string; label: string; score: number }[]; levels: { key: string; label: string; min: number }[];
  history: { fromLabel: string | null; toLabel: string; note: string | null; createdAt: string }[] };

export default function RankingPage() {
  const [d, setD] = useState<R | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<R>("/api/b2f/ranking").then(setD).catch((e) => setError(e.message)); }, []);
  if (!d) return error ? <div className="banner bad">{error}</div> : <p className="muted">Loading…</p>;
  const idx = d.levels.findIndex((l) => l.key === d.starLevel);
  const next = d.levels[idx + 1];
  return (
    <>
      <div className="page-head"><div><h1>Star Ranking</h1><p>Based on training, ticketing knowledge, booking accuracy, customer service and business performance.</p></div></div>
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div className="id-card">
          <div className="tiny" style={{ opacity: .8, letterSpacing: ".1em" }}>MY RANKING</div>
          <div style={{ fontSize: 34, fontWeight: 800, margin: "6px 0" }}>{d.starLabel}</div>
          <div style={{ fontSize: 22 }}><Stars level={d.starLevel} /></div>
          <div className="small" style={{ marginTop: 10 }}>Overall score <b>{d.overall}/100</b></div>
          {next && <div className="small" style={{ opacity: .85 }}>Next: {next.label} from a score of {next.min}</div>}
        </div>
        <div className="card">
          <h2>Score by area</h2>
          {d.criteria.map((c) => (
            <div key={c.key} style={{ marginBottom: 12 }}>
              <div className="row between small"><span>{c.label}</span><b>{c.score}</b></div>
              <div className="progress"><div style={{ width: `${c.score}%` }} /></div>
            </div>
          ))}
          <p className="tiny muted">Scores are reviewed by the ZAMRA B2F team. Complete classes and assignments and send accurate booking requests to move up.</p>
        </div>
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <h2>Levels</h2>
        <div className="row">{d.levels.map((l) => <span key={l.key} className={`badge ${l.key === d.starLevel ? "gold" : "mute"}`}>{l.label} · {l.min}+</span>)}</div>
        <p className="small muted" style={{ marginTop: 10 }}>Higher levels can apply for direct access to the booking portal. <Link href="/app/bookings">Check eligibility</Link></p>
      </div>
      {d.history.length > 0 && <div className="card" style={{ marginTop: 14 }}><h2>History</h2><ul className="list">{d.history.map((h, i) =>
        <li key={i} className="small"><b>{h.fromLabel && h.fromLabel !== h.toLabel ? `${h.fromLabel} → ${h.toLabel}` : `Scores updated (${h.toLabel})`}</b> <span className="muted">· {fmtDate(h.createdAt)}</span>{h.note && <div className="muted">{h.note}</div>}</li>)}</ul></div>}
    </>
  );
}
