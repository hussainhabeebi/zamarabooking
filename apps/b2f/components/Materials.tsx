"use client";
import { openFile } from "../lib/api";

export type Material = { id: string; title: string; kind: string; url: string | null; fileName: string | null; hasFile: boolean; course?: string | null };

export default function Materials({ items, onError }: { items: Material[]; onError: (m: string) => void }) {
  if (items.length === 0) return <div className="card empty">No study materials yet.</div>;
  const icon: Record<string, string> = { PDF: "📄", VIDEO: "🎬", LINK: "🔗", DOC: "📝", IMAGE: "🖼️" };
  return (
    <div className="card"><ul className="list">{items.map((m) => (
      <li key={m.id} className="row between">
        <div className="grow"><b>{icon[m.kind] ?? "📄"} {m.title}</b>{m.course !== undefined && <div className="tiny muted">{m.course ?? "For all freelancers"}</div>}</div>
        {m.hasFile ? <button className="btn sm" onClick={() => openFile(`/api/b2f/materials/${m.id}/file`).catch((e) => onError(e.message))}>Open</button>
          : m.url ? <a className="btn sm" href={m.url} target="_blank" rel="noreferrer">Open</a> : null}
      </li>
    ))}</ul></div>
  );
}

