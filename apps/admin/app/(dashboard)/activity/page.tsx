"use client";
// Admin → Activity log: who changed what in the admin panel (the audit log). Full admins only.
import { useCallback, useEffect, useState } from "react";
import { adminApi } from "../../../lib/files";
import { ui } from "../../../lib/ui";

type Row = { id: string; action: string; entity: string; entityId: string | null; at: string; by: string; role: string | null };
const when = (s: string) => new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
const nice = (a: string) => a.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

export default function ActivityPage() {
  const [userId, setUserId] = useState("");
  const [entity, setEntity] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ rows: Row[]; total: number; pageSize: number; entities: string[]; staff: { id: string; name: string }[] } | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const s = new URLSearchParams({ page: String(page) });
    if (userId) s.set("userId", userId);
    if (entity) s.set("entity", entity);
    adminApi(`/api/admin/activity?${s}`).then(setData).catch((e) => setError(e.message));
  }, [userId, entity, page]);
  useEffect(() => { load(); }, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div style={{ maxWidth: 1100 }}>
      <h1 style={ui.h1}>Activity log</h1>
      <p style={ui.sub}>Who created or changed what: leads, bookings, staff, settings, wallet and agent actions. Lead calls and notes are also in each lead&apos;s history.</p>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <select style={ui.input} value={userId} onChange={(e) => { setUserId(e.target.value); setPage(1); }}>
          <option value="">Everyone</option>{data?.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select style={ui.input} value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }}>
          <option value="">Everything</option>{data?.entities.map((e) => <option key={e} value={e}>{e}</option>)}
        </select>
      </div>
      {error && <p style={ui.err}>{error}</p>}
      {data && (
        <div style={ui.card}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead><tr>{["When", "Who", "Action", "Record"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td style={ui.td}>{when(r.at)}</td>
                    <td style={ui.td}>{r.by}{r.role && <span style={ui.muted}> · {r.role.replace(/_/g, " ").toLowerCase()}</span>}</td>
                    <td style={ui.td}>{nice(r.action)}</td>
                    <td style={ui.td}>{r.entity}{r.entityId && <span style={ui.muted}> {r.entityId.slice(0, 8)}</span>}</td>
                  </tr>
                ))}
                {!data.rows.length && <tr><td style={ui.td} colSpan={4}>Nothing recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
              <button style={ui.ghost} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Previous</button>
              <span style={ui.muted}>Page {page} of {pages}</span>
              <button style={ui.ghost} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next →</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
