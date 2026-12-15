"use client";
// Admin → ZAMRA B2F → Posters: daily flight fare posters and marketing posters freelancers download and share.
import { useCallback, useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import { Field, Page, Pill, b2fApi, b2fForm, day, input, posterImage } from "../../../../lib/b2f";

type Poster = { id: string; kind: string; title: string; caption: string | null; origin: string | null; destination: string | null; fare: number | null;
  travelDate: string | null; validUntil: string | null; isActive: boolean; createdAt: string };

const today = () => new Date().toISOString().slice(0, 10);

export default function MarketingPage() {
  const [kind, setKind] = useState("FARE");
  const [items, setItems] = useState<Poster[] | null>(null);
  const [f, setF] = useState({ title: "", caption: "", origin: "", destination: "", fare: "", travelDate: "", validUntil: "", notify: true });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  const load = useCallback(() => { b2fApi(`/posters?kind=${kind}`).then((r) => setItems(r.posters)).catch((e) => setMsg({ err: e.message })); }, [kind]);
  useEffect(() => { setItems(null); load(); }, [load]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  async function upload() {
    if (!file) return setMsg({ err: "Choose the poster image." });
    setBusy(true); setMsg({});
    const fd = new FormData();
    fd.set("kind", kind); fd.set("image", file); fd.set("notify", f.notify ? "1" : "0");
    for (const k of ["title", "caption", "origin", "destination", "fare", "travelDate", "validUntil"] as const) fd.set(k, f[k]);
    try {
      await b2fForm("/posters", fd);
      setMsg({ ok: f.notify ? "Poster published — freelancers are being told on WhatsApp." : "Poster published." });
      setF({ title: "", caption: "", origin: "", destination: "", fare: "", travelDate: "", validUntil: "", notify: true }); setFile(null);
      const el = document.getElementById("poster-file") as HTMLInputElement | null; if (el) el.value = "";
      load();
    } catch (e) { setMsg({ err: (e as Error).message }); } finally { setBusy(false); }
  }
  const patch = (id: string, body: object) => b2fApi(`/posters/${id}`, "PATCH", body).then(load).catch((e) => setMsg({ err: e.message }));
  return (
    <Page title="Fare & marketing posters" sub="Upload today's fare posters and business-growth posters. Freelancers download them or share them straight to WhatsApp.">
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        <button style={ui.chip(kind === "FARE")} onClick={() => setKind("FARE")}>Daily fare posters</button>
        <button style={ui.chip(kind === "MARKETING")} onClick={() => setKind("MARKETING")}>Marketing posters</button>
      </div>
      {msg.ok && <div style={ui.ok}>{msg.ok}</div>}{msg.err && <div style={ui.err}>{msg.err}</div>}
      <div style={ui.card}>
        <h2 style={ui.h2}>New {kind === "FARE" ? "fare" : "marketing"} poster</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
          <Field label="Title"><input style={input} value={f.title} onChange={set("title")} placeholder={kind === "FARE" ? "Kochi → Dubai from ₹9,999" : "Book Umrah with us"} /></Field>
          {kind === "FARE" && <>
            <Field label="From"><input style={input} value={f.origin} onChange={set("origin")} placeholder="COK" /></Field>
            <Field label="To"><input style={input} value={f.destination} onChange={set("destination")} placeholder="DXB" /></Field>
            <Field label="Fare (₹)"><input type="number" style={input} value={f.fare} onChange={set("fare")} /></Field>
            <Field label="Travel date"><input type="date" style={input} value={f.travelDate} onChange={set("travelDate")} /></Field>
          </>}
          <Field label="Show until (optional)"><input type="date" min={today()} style={input} value={f.validUntil} onChange={set("validUntil")} /></Field>
          <Field label="Image (JPG/PNG/WEBP, 8 MB)"><input id="poster-file" type="file" accept="image/jpeg,image/png,image/webp" style={input} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        </div>
        <Field label="Caption to share with the poster" style={{ marginTop: 10 }}><textarea style={{ ...input, minHeight: 60 }} value={f.caption} onChange={set("caption")} /></Field>
        <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
          <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={f.notify} onChange={(e) => setF({ ...f, notify: e.target.checked })} /> Tell every active freelancer on WhatsApp</label>
          <button style={ui.btn} disabled={busy || !f.title} onClick={upload}>{busy ? "Uploading…" : "Publish poster"}</button>
        </div>
      </div>
      {!items ? <p style={ui.muted}>Loading…</p> : items.length === 0 ? <p style={ui.muted}>No posters yet.</p> : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
          {items.map((x) => {
            const expired = !!x.validUntil && x.validUntil < today();
            return (
              <div key={x.id} style={{ ...ui.card, padding: 10, marginBottom: 0, opacity: x.isActive && !expired ? 1 : 0.55 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={posterImage(x.id)} alt={x.title} style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 8, background: "#0f172a" }} />
                <div style={{ ...ui.text, fontWeight: 700, marginTop: 6 }}>{x.title}</div>
                <div style={ui.muted}>{x.origin && x.destination ? `${x.origin} → ${x.destination} · ` : ""}{x.fare ? `${money(x.fare)} · ` : ""}{x.travelDate ? day(x.travelDate) : day(x.createdAt)}</div>
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {expired ? <Pill text="Expired" color="#94a3b8" /> : <Pill text={x.isActive ? "Live" : "Hidden"} color={x.isActive ? "#4ade80" : "#94a3b8"} />}
                  <button style={{ ...ui.ghost, padding: "4px 8px" }} onClick={() => patch(x.id, { isActive: !x.isActive })}>{x.isActive ? "Hide" : "Show"}</button>
                  <button style={{ ...ui.ghost, padding: "4px 8px" }} onClick={() => confirm("Delete this poster?") && b2fApi(`/posters/${x.id}`, "DELETE").then(load)}>Delete</button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Page>
  );
}
