"use client";
// Admin → Visa: applications sent from zamrabooking.com/visa and the visa price list (docs/visa.md).
import { useCallback, useEffect, useState } from "react";
import { adminApi, openAdminFile } from "../../../lib/files";
import { money, ui } from "../../../lib/ui";

type Service = {
  id: string; country: string; category: string; name: string; duration: string | null;
  adultPrice: number | null; childPrice: number | null; currency: string; requirements: string[]; notes: string | null; sortOrder: number; active: boolean;
};
type Attachment = { key: string; name: string; type: string; size: number; label?: string };
type Application = {
  id: string; reference: string; service: { country: string; name: string; duration: string | null; category: string };
  adults: number; children: number; travelDate: string | null; name: string; phone: string; email: string | null; notes: string | null;
  attachments: Attachment[]; status: string; statusLabel: string; estimatedAmount: number | null; quotedAmount: number | null; currency: string;
  adminNote: string | null; internalNote: string | null; createdAt: string; updatedAt: string;
};

const STATUSES: [string, string][] = [
  ["NEW", "Received"], ["IN_PROGRESS", "In progress"], ["DOCS_NEEDED", "More documents needed"],
  ["APPROVED", "Approved"], ["REJECTED", "Rejected"], ["CANCELLED", "Cancelled"],
];
const COLOR: Record<string, string> = { NEW: "#60a5fa", IN_PROGRESS: "#fbbf24", DOCS_NEEDED: "#f87171", APPROVED: "#4ade80", REJECTED: "#94a3b8", CANCELLED: "#94a3b8" };
const when = (s: string) => new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function VisaAdminPage() {
  const [tab, setTab] = useState<"applications" | "services">("applications");
  return (
    <div style={{ maxWidth: 1100 }}>
      <h1 style={ui.h1}>Visa</h1>
      <p style={ui.sub}>Applications from zamrabooking.com/visa (no payment is taken online) and the price list shown on the website.</p>
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <button style={ui.chip(tab === "applications")} onClick={() => setTab("applications")}>Applications</button>
        <button style={ui.chip(tab === "services")} onClick={() => setTab("services")}>Price list</button>
      </div>
      {tab === "applications" ? <Applications /> : <Services />}
    </div>
  );
}

// ── Applications ─────────────────────────────────────────────────────────────

function Applications() {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ applications: Application[]; total: number; pageSize: number; counts: Record<string, number> } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page) });
    if (status) p.set("status", status);
    if (q.trim()) p.set("q", q.trim());
    adminApi(`/api/admin/visa/applications?${p}`).then(setData).catch((e) => setError(e.message));
  }, [status, q, page]);
  useEffect(() => { load(); }, [status, page]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        <button style={ui.chip(status === "")} onClick={() => { setStatus(""); setPage(1); }}>All ({all})</button>
        {STATUSES.map(([k, label]) => <button key={k} style={ui.chip(status === k)} onClick={() => { setStatus(k); setPage(1); }}>{label} ({data?.counts[k] ?? 0})</button>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }} style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <input style={{ ...ui.input, flex: 1, maxWidth: 360 }} placeholder="Reference, name, mobile or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <button style={ui.ghost} type="submit">Search</button>
      </form>
      {error && <div style={ui.err}>{error}</div>}
      {!data ? <p style={ui.muted}>Loading…</p> : data.applications.length === 0 ? <div style={ui.card}><p style={ui.muted}>No applications{status || q ? " match this filter" : " yet"}.</p></div> :
        data.applications.map((a) => <ApplicationCard key={a.id} app={a} onSaved={load} />)}
      {pages > 1 && (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button style={ui.ghost} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Newer</button>
          <span style={ui.muted}>Page {page} of {pages}</span>
          <button style={ui.ghost} disabled={page >= pages} onClick={() => setPage(page + 1)}>Older →</button>
        </div>
      )}
    </>
  );
}

function ApplicationCard({ app, onSaved }: { app: Application; onSaved: () => void }) {
  const [open, setOpen] = useState(app.status === "NEW");
  const [status, setStatus] = useState(app.status);
  const [quoted, setQuoted] = useState(app.quotedAmount == null ? "" : String(app.quotedAmount));
  const [adminNote, setAdminNote] = useState(app.adminNote ?? "");
  const [internalNote, setInternalNote] = useState(app.internalNote ?? "");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const quotedAmount = quoted.trim() === "" ? null : Number(quoted);
      if (quotedAmount != null && (!Number.isFinite(quotedAmount) || quotedAmount < 0)) throw new Error("Enter a valid price");
      const r = await adminApi<{ notified: boolean }>(`/api/admin/visa/applications/${app.id}`, {
        method: "PATCH", body: JSON.stringify({ status, quotedAmount, adminNote, internalNote, notify }),
      });
      setMsg({ ok: true, text: r.notified ? "Saved. The customer was sent the update." : "Saved." });
      onSaved();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Couldn't save" }); }
    finally { setBusy(false); }
  }

  const travellers = `${app.adults} adult${app.adults === 1 ? "" : "s"}${app.children ? `, ${app.children} child${app.children === 1 ? "" : "ren"}` : ""}`;
  const wa = `https://wa.me/${app.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`Hi ${app.name}, this is ZamraBooking about your visa application ${app.reference}.`)}`;
  return (
    <div style={ui.card}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", cursor: "pointer" }} onClick={() => setOpen(!open)}>
        <div>
          <div style={{ ...ui.text, fontWeight: 700, fontSize: 15 }}>{app.reference} · {app.name}</div>
          <div style={ui.muted}>{app.service.country} – {app.service.name} · {travellers} · {when(app.createdAt)}</div>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ ...ui.text, fontWeight: 700 }}>{app.quotedAmount != null ? money(app.quotedAmount, app.currency) : app.estimatedAmount != null ? `≈ ${money(app.estimatedAmount, app.currency)}` : "Price on request"}</span>
          <span style={{ color: COLOR[app.status] ?? "#94a3b8", border: `1px solid ${COLOR[app.status] ?? "#334155"}`, borderRadius: 999, padding: "3px 10px", fontSize: 12, fontWeight: 700 }}>{app.statusLabel}</span>
        </div>
      </div>
      {open && (
        <div style={{ marginTop: 14, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16 }}>
          <div>
            <table style={{ borderCollapse: "collapse", width: "100%" }}><tbody>
              {([
                ["Mobile", <a key="p" href={wa} target="_blank" rel="noreferrer" style={{ color: "#60a5fa" }}>{app.phone} (WhatsApp)</a>],
                ["Email", app.email ? <a key="e" href={`mailto:${app.email}`} style={{ color: "#60a5fa" }}>{app.email}</a> : "—"],
                ["Travel date", app.travelDate ?? "—"],
                ["Price-list estimate", app.estimatedAmount != null ? money(app.estimatedAmount, app.currency) : "On request"],
                ["Customer note", app.notes ?? "—"],
                ["Updated", when(app.updatedAt)],
              ] as [string, React.ReactNode][]).map(([k, v]) => <tr key={k}><td style={{ ...ui.td, color: "#64748b", width: 140 }}>{k}</td><td style={ui.td}>{v}</td></tr>)}
            </tbody></table>
            <h3 style={{ ...ui.h2, marginTop: 14, fontSize: 13 }}>Documents ({app.attachments.length})</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {app.attachments.map((f) => (
                <button key={f.key} style={{ ...ui.ghost, textAlign: "left", fontWeight: 500 }}
                  onClick={() => openAdminFile(`/api/admin/visa/applications/${app.id}/file?key=${encodeURIComponent(f.key)}`).catch((e) => setMsg({ ok: false, text: e.message }))}>
                  📄 {f.label ? <b>{f.label}: </b> : null}{f.name} <span style={ui.muted}>({Math.ceil(f.size / 1024)} KB)</span>
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={ui.label}>Status
              <select style={ui.input} value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            </label>
            <label style={ui.label}>Confirmed price ({app.currency}, total for all travellers)
              <input style={ui.input} inputMode="decimal" value={quoted} onChange={(e) => setQuoted(e.target.value)} placeholder={app.estimatedAmount != null ? String(app.estimatedAmount) : "e.g. 7500"} />
            </label>
            <label style={ui.label}>Message to the customer (shown on the status page and sent with the update)
              <textarea style={{ ...ui.input, minHeight: 70 }} maxLength={1000} value={adminNote} onChange={(e) => setAdminNote(e.target.value)} placeholder="e.g. Please send a clearer passport back page." />
            </label>
            <label style={ui.label}>Internal note (staff only)
              <textarea style={{ ...ui.input, minHeight: 50 }} maxLength={2000} value={internalNote} onChange={(e) => setInternalNote(e.target.value)} />
            </label>
            <label style={{ ...ui.text, display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send the customer the update (WhatsApp / email) if status, price or message changed
            </label>
            <div><button style={ui.btn} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button></div>
            {msg && <div style={msg.ok ? ui.ok : ui.err}>{msg.text}</div>}
            <p style={ui.muted}>Payment is collected offline after you confirm the price. Nothing here charges the customer.</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Price list ───────────────────────────────────────────────────────────────

type Draft = { country: string; category: string; name: string; duration: string; adultPrice: string; childPrice: string; requirements: string; notes: string; sortOrder: string; active: boolean };
const EMPTY: Draft = { country: "", category: "VISA", name: "", duration: "", adultPrice: "", childPrice: "", requirements: "", notes: "", sortOrder: "0", active: true };
const toDraft = (s: Service): Draft => ({
  country: s.country, category: s.category, name: s.name, duration: s.duration ?? "", adultPrice: s.adultPrice == null ? "" : String(s.adultPrice),
  childPrice: s.childPrice == null ? "" : String(s.childPrice), requirements: s.requirements.join("\n"), notes: s.notes ?? "", sortOrder: String(s.sortOrder), active: s.active,
});

function Services() {
  const [list, setList] = useState<Service[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => adminApi<{ services: Service[] }>("/api/admin/visa/services").then((d) => setList(d.services)).catch((e) => setMsg({ ok: false, text: e.message }));
  useEffect(() => { load(); }, []);

  function priceOf(v: string, label: string) {
    if (v.trim() === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${label}: enter a number, or leave it empty for "Price on request"`);
    return n;
  }

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const body = {
        country: draft.country.trim(), category: draft.category, name: draft.name.trim(), duration: draft.duration.trim() || null,
        adultPrice: priceOf(draft.adultPrice, "Adult price"), childPrice: priceOf(draft.childPrice, "Child price"), currency: "INR",
        requirements: draft.requirements.split("\n").map((l) => l.trim()).filter(Boolean), notes: draft.notes.trim() || null,
        sortOrder: Math.max(0, Math.trunc(Number(draft.sortOrder) || 0)), active: draft.active,
      };
      if (editing === "new") await adminApi("/api/admin/visa/services", { method: "POST", body: JSON.stringify(body) });
      else await adminApi(`/api/admin/visa/services/${editing}`, { method: "PATCH", body: JSON.stringify(body) });
      setMsg({ ok: true, text: "Saved. The website shows the change within about a minute." });
      setEditing(null); load();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Couldn't save" }); }
    finally { setBusy(false); }
  }

  async function toggle(s: Service) {
    try { await adminApi(`/api/admin/visa/services/${s.id}`, { method: "PATCH", body: JSON.stringify({ active: !s.active }) }); load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Couldn't update" }); }
  }

  async function starter() {
    setBusy(true);
    try { await adminApi("/api/admin/visa/services/starter", { method: "POST", body: "{}" }); setMsg({ ok: true, text: "Starter list added. Fill in the UAE prices." }); load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Couldn't add" }); }
    finally { setBusy(false); }
  }

  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setDraft({ ...draft, [k]: e.target.value });
  return (
    <>
      {msg && <div style={msg.ok ? ui.ok : ui.err}>{msg.text}</div>}
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <button style={ui.btn} onClick={() => { setEditing("new"); setDraft(EMPTY); }}>+ Add service</button>
        {list?.length === 0 && <button style={ui.ghost} disabled={busy} onClick={starter}>Add starter list (Dubai 30/60 days, Umrah, Apostille)</button>}
      </div>

      {editing && (
        <div style={ui.card}>
          <h2 style={ui.h2}>{editing === "new" ? "New service" : "Edit service"}</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
            <label style={ui.label}>Country<input style={ui.input} value={draft.country} onChange={set("country")} placeholder="United Arab Emirates" /></label>
            <label style={ui.label}>Type<select style={ui.input} value={draft.category} onChange={set("category")}><option value="VISA">Visa</option><option value="DOCUMENT">Document service</option></select></label>
            <label style={ui.label}>Name<input style={ui.input} value={draft.name} onChange={set("name")} placeholder="Dubai visit visa – 30 days" /></label>
            <label style={ui.label}>Processing time<input style={ui.input} value={draft.duration} onChange={set("duration")} placeholder="3–5 working days" /></label>
            <label style={ui.label}>Adult price (INR, empty = on request)<input style={ui.input} inputMode="decimal" value={draft.adultPrice} onChange={set("adultPrice")} /></label>
            <label style={ui.label}>Child price (empty = same as adult)<input style={ui.input} inputMode="decimal" value={draft.childPrice} onChange={set("childPrice")} /></label>
            <label style={ui.label}>Order (smaller first)<input style={ui.input} inputMode="numeric" value={draft.sortOrder} onChange={set("sortOrder")} /></label>
            <label style={{ ...ui.label, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 18 }}><input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> Shown on the website</label>
          </div>
          <label style={{ ...ui.label, marginTop: 10 }}>Documents needed (one per line; each gets its own upload box)
            <textarea style={{ ...ui.input, minHeight: 90 }} value={draft.requirements} onChange={set("requirements")} placeholder={"Passport front page\nPassport back page\nPhoto (white background)"} />
          </label>
          <label style={{ ...ui.label, marginTop: 10 }}>Note shown on the website (optional)
            <textarea style={{ ...ui.input, minHeight: 50 }} maxLength={500} value={draft.notes} onChange={set("notes")} />
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button style={ui.btn} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
            <button style={ui.ghost} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div style={{ ...ui.card, padding: 0, overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>{["Country", "Service", "Processing", "Adult", "Child", "Documents", "Website", ""].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>
            {!list ? <tr><td style={ui.td} colSpan={8}>Loading…</td></tr> : list.length === 0 ? <tr><td style={ui.td} colSpan={8}>No services yet. Add the starter list or a service.</td></tr> :
              list.map((s) => (
                <tr key={s.id} style={{ opacity: s.active ? 1 : 0.55 }}>
                  <td style={ui.td}>{s.country}</td>
                  <td style={ui.td}>{s.name}{s.category === "DOCUMENT" && <div style={ui.muted}>Document service</div>}</td>
                  <td style={ui.td}>{s.duration ?? "—"}</td>
                  <td style={ui.td}>{s.adultPrice != null ? money(s.adultPrice, s.currency) : <span style={{ color: "#fbbf24" }}>On request</span>}</td>
                  <td style={ui.td}>{s.childPrice != null ? money(s.childPrice, s.currency) : <span style={ui.muted}>same</span>}</td>
                  <td style={ui.td}>{s.requirements.length}</td>
                  <td style={ui.td}><button style={ui.chip(s.active)} onClick={() => toggle(s)}>{s.active ? "Shown" : "Hidden"}</button></td>
                  <td style={ui.td}><button style={ui.ghost} onClick={() => { setEditing(s.id); setDraft(toDraft(s)); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</button></td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
