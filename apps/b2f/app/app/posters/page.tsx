"use client";
import { useEffect, useState } from "react";
import { api, fmtDate, money, posterUrl } from "../../../lib/api";

type Poster = { id: string; kind: string; title: string; caption: string | null; origin: string | null; destination: string | null; fare: number | null; travelDate: string | null; validUntil: string | null; createdAt: string };

export default function PostersPage() {
  const [kind, setKind] = useState<"FARE" | "MARKETING">("FARE");
  const [items, setItems] = useState<Poster[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("kind");
    if (k === "MARKETING") setKind("MARKETING");
  }, []);
  useEffect(() => { setItems(null); api<{ posters: Poster[] }>(`/api/b2f/posters?kind=${kind}`).then((r) => setItems(r.posters)).catch((e) => setError(e.message)); }, [kind]);

  async function share(p: Poster) {
    const text = [p.title, p.caption].filter(Boolean).join("\n");
    try {
      const blob = await (await fetch(posterUrl(p.id))).blob();
      const file = new File([blob], `${p.title.replace(/[^\w-]+/g, "_")}.${blob.type.split("/")[1] ?? "jpg"}`, { type: blob.type });
      if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], text }); return; }
    } catch { /* fall back to WhatsApp text */ }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${posterUrl(p.id)}`)}`, "_blank");
  }
  async function copy(p: Poster) {
    try { await navigator.clipboard.writeText([p.title, p.caption].filter(Boolean).join("\n")); setNote("Caption copied."); setTimeout(() => setNote(""), 2000); } catch {}
  }
  return (
    <>
      <div className="page-head"><div><h1>{kind === "FARE" ? "Daily Flight Fare Posters" : "Marketing Posters"}</h1><p>Download and share with your customers on WhatsApp, Instagram and Facebook.</p></div></div>
      <div className="tabs">
        <button className={`tab ${kind === "FARE" ? "on" : ""}`} onClick={() => setKind("FARE")}>Daily fare posters</button>
        <button className={`tab ${kind === "MARKETING" ? "on" : ""}`} onClick={() => setKind("MARKETING")}>Marketing posters</button>
      </div>
      {error && <div className="banner bad">{error}</div>}{note && <div className="banner ok">{note}</div>}
      {!items ? <p className="muted">Loading…</p> : items.length === 0 ? <div className="card empty">No posters yet. New ones are added regularly.</div> : (
        <div className="grid-3">{items.map((p) => (
          <div key={p.id} className="poster">
            <a href={posterUrl(p.id)} target="_blank" rel="noreferrer"><img src={posterUrl(p.id)} alt={p.title} loading="lazy" /></a>
            <div className="b">
              <b>{p.title}</b>
              {(p.origin || p.fare || p.travelDate) && <div className="small">{[p.origin && p.destination ? `${p.origin} → ${p.destination}` : "", p.fare ? `from ${money(p.fare)}` : "", p.travelDate ? fmtDate(p.travelDate) : ""].filter(Boolean).join(" · ")}</div>}
              {p.caption && <div className="small muted" style={{ whiteSpace: "pre-line" }}>{p.caption}</div>}
              {p.validUntil && <div className="tiny muted">Valid until {fmtDate(p.validUntil)}</div>}
              <div className="row" style={{ marginTop: "auto" }}>
                <button className="btn sm" style={{ background: "#25D366" }} onClick={() => share(p)}>Share</button>
                <a className="btn ghost sm" href={posterUrl(p.id)} download target="_blank" rel="noreferrer">Download</a>
                {p.caption && <button className="btn ghost sm" onClick={() => copy(p)}>Copy text</button>}
              </div>
            </div>
          </div>
        ))}</div>
      )}
    </>
  );
}
