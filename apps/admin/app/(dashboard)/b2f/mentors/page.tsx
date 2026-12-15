"use client";
// Admin → ZAMRA B2F → Mentors: trainers who guide freelancers and take classes.
import { useCallback, useEffect, useState } from "react";
import { ui } from "../../../../lib/ui";
import { Field, Modal, Page, Pill, b2fApi, input } from "../../../../lib/b2f";

type Mentor = { id: string; name: string; phone: string | null; email: string | null; expertise: string | null; bio: string | null; isActive: boolean; freelancers: number };

export default function MentorsPage() {
  const [items, setItems] = useState<Mentor[] | null>(null);
  const [edit, setEdit] = useState<Partial<Mentor> | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => { b2fApi("/mentors").then((r) => setItems(r.mentors)).catch((e) => setError(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  async function save() {
    if (!edit) return;
    setError("");
    try { if (edit.id) await b2fApi(`/mentors/${edit.id}`, "PATCH", edit); else await b2fApi("/mentors", "POST", { ...edit, isActive: edit.isActive ?? true }); setEdit(null); load(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <Page title="Mentors" sub="Assign a mentor to each freelancer (Freelancers → open one) and to each course."
      actions={<button style={ui.btn} onClick={() => setEdit({ isActive: true })}>+ Add mentor</button>}>
      {error && <div style={ui.err}>{error}</div>}
      <div style={{ ...ui.card, overflowX: "auto" }}>
        {!items ? <p style={ui.muted}>Loading…</p> : items.length === 0 ? <p style={ui.muted}>No mentors yet.</p> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr>{["Mentor", "Contact", "Expertise", "Freelancers", "Status", ""].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{items.map((m) => (
              <tr key={m.id}>
                <td style={ui.td}><b>{m.name}</b></td>
                <td style={ui.td}>{m.phone}<br /><span style={ui.muted}>{m.email}</span></td>
                <td style={ui.td}>{m.expertise}</td>
                <td style={ui.td}>{m.freelancers}</td>
                <td style={ui.td}><Pill text={m.isActive ? "Active" : "Inactive"} color={m.isActive ? "#4ade80" : "#94a3b8"} /></td>
                <td style={ui.td}><button style={ui.ghost} onClick={() => setEdit(m)}>Edit</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {edit && (
        <Modal title={edit.id ? "Edit mentor" : "Add mentor"} onClose={() => setEdit(null)}>
          {error && <div style={ui.err}>{error}</div>}
          <div style={{ display: "grid", gap: 10 }}>
            <Field label="Name"><input style={input} value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Field label="Mobile"><input style={input} value={edit.phone ?? ""} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
              <Field label="Email"><input style={input} value={edit.email ?? ""} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
            </div>
            <Field label="Expertise"><input style={input} value={edit.expertise ?? ""} onChange={(e) => setEdit({ ...edit, expertise: e.target.value })} placeholder="GDS ticketing, Gulf sector fares" /></Field>
            <Field label="About"><textarea style={{ ...input, minHeight: 80 }} value={edit.bio ?? ""} onChange={(e) => setEdit({ ...edit, bio: e.target.value })} /></Field>
            <label style={{ ...ui.text, display: "flex", gap: 8 }}><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <button style={ui.btn} onClick={save}>Save</button>
              {edit.id && <button style={ui.ghost} onClick={() => confirm("Delete this mentor? Their freelancers and courses will have no mentor.") && b2fApi(`/mentors/${edit.id}`, "DELETE").then(() => { setEdit(null); load(); })}>Delete</button>}
            </div>
          </div>
        </Modal>
      )}
    </Page>
  );
}
