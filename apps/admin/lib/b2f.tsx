"use client";
// Shared helpers for Admin → ZAMRA B2F pages (docs/b2f.md).
import type { CSSProperties, ReactNode } from "react";
import { API, TENANT, getAuthToken } from "./api";
import { ui } from "./ui";

export { adminApi, openAdminFile } from "./files";

/** JSON call with a method and body. */
export async function b2fApi<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`${API}/api/admin/b2f${path}`, {
    method, headers: { "Content-Type": "application/json", "x-tenant-slug": TENANT, Authorization: `Bearer ${getAuthToken()}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

/** Multipart upload (posters, study materials). */
export async function b2fForm<T = any>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`${API}/api/admin/b2f${path}`, { method: "POST", body: form, headers: { "x-tenant-slug": TENANT, Authorization: `Bearer ${getAuthToken()}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

/** Downloads an authenticated file (CSV). */
export async function b2fDownload(path: string, filename: string) {
  const res = await fetch(`${API}/api/admin/b2f${path}`, { headers: { "x-tenant-slug": TENANT, Authorization: `Bearer ${getAuthToken()}` } });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const posterImage = (id: string) => `${API}/api/b2f/public/posters/${id}/image`;
export const B2F_SITE = "https://b2f.zamrabooking.com";

export const LEVELS: [string, string][] = [["STARTER", "Starter"], ["STAR1", "1 Star"], ["STAR2", "2 Star"], ["STAR3", "3 Star"], ["STAR4", "4 Star"]];
export const levelLabel = (k: string) => LEVELS.find(([x]) => x === k)?.[1] ?? k;
export const SCORE_LABEL: Record<string, string> = { training: "Training completion", knowledge: "Ticketing knowledge", accuracy: "Booking accuracy", service: "Customer service", business: "Business performance" };
export const FREELANCER_STATUS: Record<string, [string, string]> = { PENDING: ["Waiting approval", "#fbbf24"], ACTIVE: ["Active", "#4ade80"], SUSPENDED: ["Suspended", "#f87171"], REJECTED: ["Rejected", "#94a3b8"] };
export const MODE_LABEL: Record<string, string> = { CENTRAL: "Mode 1 — central", DIRECT_REQUESTED: "Mode 2 requested", DIRECT_APPROVED: "Mode 2 — direct access", DIRECT_REJECTED: "Mode 2 not approved" };
export const REQ_STATUS: Record<string, [string, string]> = {
  SUBMITTED: ["Submitted", "#60a5fa"], IN_PROGRESS: ["Checking fares", "#fbbf24"], QUOTED: ["Fare quoted", "#f59e0b"], APPROVED: ["Approved — issue ticket", "#a78bfa"],
  TICKETED: ["Ticketed", "#4ade80"], CANCELLED: ["Cancelled", "#94a3b8"], REJECTED: ["Not possible", "#f87171"],
};
export const ENROL_STATUS: Record<string, [string, string]> = { PENDING_PAYMENT: ["Payment due", "#fbbf24"], PAYMENT_SUBMITTED: ["Payment to verify", "#60a5fa"], ACTIVE: ["Access open", "#4ade80"], REJECTED: ["Rejected", "#94a3b8"] };

export const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
export const day = (s: string | null | undefined) => (s ? new Date(s.length === 10 ? `${s}T00:00:00` : s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");
/** ISO → value for <input type="datetime-local"> in local time. */
export const toLocalInput = (s: string | null | undefined) => {
  if (!s) return "";
  const d = new Date(s); const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 16);
};
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function Pill({ text, color }: { text: string; color: string }) {
  return <span style={{ display: "inline-block", fontSize: 11, fontWeight: 700, padding: "3px 8px", borderRadius: 999, color, background: `${color}22`, border: `1px solid ${color}55`, whiteSpace: "nowrap" }}>{text}</span>;
}

export function Page({ title, sub, children, actions }: { title: string; sub?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div style={{ maxWidth: 1200 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
        <div><h1 style={ui.h1}>{title}</h1>{sub && <p style={ui.sub}>{sub}</p>}</div>{actions}
      </div>
      {children}
    </div>
  );
}

export function Modal({ title, onClose, children, width = 640 }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(2,6,23,.7)", zIndex: 100, display: "flex", justifyContent: "center", alignItems: "flex-start", padding: "40px 12px", overflowY: "auto" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ ...ui.card, width: "100%", maxWidth: width, marginBottom: 40 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}><h2 style={{ ...ui.h2, margin: 0 }}>{title}</h2><button style={ui.ghost} onClick={onClose}>✕</button></div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children, style }: { label: string; children: ReactNode; style?: CSSProperties }) {
  return <label style={{ ...ui.label, ...style }}>{label}{children}</label>;
}

export function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
      <button style={ui.ghost} disabled={page <= 1} onClick={() => onPage(page - 1)}>← Newer</button>
      <span style={ui.muted}>Page {page} of {pages} · {total}</span>
      <button style={ui.ghost} disabled={page >= pages} onClick={() => onPage(page + 1)}>Older →</button>
    </div>
  );
}

export const input = { ...ui.input, width: "100%" } as CSSProperties;
export const grid = (cols: number): CSSProperties => ({ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${Math.floor(900 / cols)}px, 1fr))`, gap: 12 });
