"use client";
// Shared bits for the Leads and Customers pages (docs/crm.md).
import { useState } from "react";
import { adminApi } from "../../../lib/files";
import { ui } from "../../../lib/ui";

export const LEAD_COLOR: Record<string, string> = {
  NEW: "#60a5fa", INTERESTED: "#38bdf8", HOT: "#fb923c", FOLLOW_UP: "#fbbf24", NEGOTIATION: "#a78bfa",
  BOOKED: "#4ade80", NOT_INTERESTED: "#94a3b8", LOST: "#64748b",
};
export const LEAD_STATUSES: [string, string][] = [
  ["NEW", "New lead"], ["INTERESTED", "Interested"], ["HOT", "Hot lead"], ["FOLLOW_UP", "Follow-up required"],
  ["NEGOTIATION", "Price negotiation"], ["BOOKED", "Booked"], ["NOT_INTERESTED", "Not interested"], ["LOST", "Lost lead"],
];
export const KIND_ICON: Record<string, string> = {
  NOTE: "📝", CALL: "📞", WHATSAPP: "💬", EMAIL: "✉️", STATUS: "🔁", ASSIGN: "👤", FOLLOW_UP: "⏰", CREATED: "✨", SYSTEM: "⚙️",
};

export const when = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

export function Badge({ status, label }: { status: string; label?: string }) {
  const c = LEAD_COLOR[status] ?? "#94a3b8";
  return <span style={{ color: c, border: `1px solid ${c}`, borderRadius: 999, padding: "2px 9px", fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>{label ?? LEAD_STATUSES.find((s) => s[0] === status)?.[1] ?? status}</span>;
}

export type Activity = { id: string; kind: string; text: string | null; fromStatus: string | null; toStatus: string | null; at: string; by: string };
export function History({ items }: { items: Activity[] }) {
  if (!items.length) return <p style={ui.muted}>No history yet.</p>;
  return (
    <ol style={{ listStyle: "none", display: "grid", gap: 8 }}>
      {items.map((a) => (
        <li key={a.id} style={{ display: "flex", gap: 10, alignItems: "flex-start", borderBottom: "1px solid #1f2a3c", paddingBottom: 8 }}>
          <span style={{ fontSize: 16 }}>{KIND_ICON[a.kind] ?? "•"}</span>
          <div style={{ flex: 1 }}>
            <div style={ui.text}>
              {a.toStatus && a.kind !== "CREATED" ? <>{a.fromStatus ? <Badge status={a.fromStatus} /> : null} → <Badge status={a.toStatus} /> </> : null}
              {a.kind === "CREATED" && a.toStatus ? <><Badge status={a.toStatus} /> </> : null}
              {a.text}
            </div>
            <div style={ui.muted}>{a.by} · {when(a.at)}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Mobile number in wa.me / tel: form. */
export const phoneDigits = (p: string | null) => (p ?? "").replace(/[^\d]/g, "");

/** Call / WhatsApp / Email buttons that open the app and record the contact in the lead's history. */
export function ContactButtons({ leadId, phone, email, name, route, onLogged }: {
  leadId: string; phone: string | null; email: string | null; name: string | null; route: string | null; onLogged: (h: Activity[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const log = async (kind: "CALL" | "WHATSAPP" | "EMAIL") => {
    setBusy(true);
    try { const r = await adminApi<{ history: Activity[] }>(`/api/admin/leads/${leadId}/activities`, { method: "POST", body: JSON.stringify({ kind }) }); onLogged(r.history); }
    catch { /* the contact itself still opens */ }
    finally { setBusy(false); }
  };
  const d = phoneDigits(phone);
  const hello = `Hello ${name?.split(" ")[0] ?? ""}, this is ZamraBooking${route ? ` about your ${route} flight search` : ""}.`;
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {d && <a href={`tel:+${d}`} onClick={() => void log("CALL")} style={{ ...ui.btn, textDecoration: "none", opacity: busy ? 0.6 : 1 }}>📞 Call</a>}
      {d && <a href={`https://wa.me/${d}?text=${encodeURIComponent(hello)}`} target="_blank" rel="noreferrer" onClick={() => void log("WHATSAPP")} style={{ ...ui.btn, background: "#15803d", textDecoration: "none" }}>💬 WhatsApp</a>}
      {email && <a href={`mailto:${email}?subject=${encodeURIComponent("Your flight search with ZamraBooking")}&body=${encodeURIComponent(hello)}`} onClick={() => void log("EMAIL")} style={{ ...ui.ghost, textDecoration: "none" }}>✉️ Email</a>}
    </div>
  );
}
