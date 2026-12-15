"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import Materials from "../../../components/Materials";

export default function MaterialsPage() {
  const [items, setItems] = useState<any[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<{ materials: any[] }>("/api/b2f/materials").then((r) => setItems(r.materials)).catch((e) => setError(e.message)); }, []);
  return (
    <>
      <div className="page-head"><div><h1>Study Materials</h1><p>Notes, guides and videos for your courses.</p></div></div>
      {error && <div className="banner bad">{error}</div>}
      {!items ? <p className="muted">Loading…</p> : <Materials items={items} onError={setError} />}
      <p className="small muted" style={{ marginTop: 12 }}>Course materials appear once your course is open. <Link href="/app/courses">My Courses</Link></p>
    </>
  );
}
