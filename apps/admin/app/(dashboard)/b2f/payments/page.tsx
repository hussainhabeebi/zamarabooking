"use client";
// Admin → ZAMRA B2F → Payment verification: manual course payments (transaction ID + screenshot).
import { useCallback, useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import { Page, Pager, Pill, b2fApi, openAdminFile, when } from "../../../../lib/b2f";

type Pay = { id: string; amount: number; currency: string; method: string | null; transactionId: string; status: string; reviewNote: string | null; reviewer: string | null;
  reviewedAt: string | null; createdAt: string; course: string; hasScreenshot: boolean; freelancer: { id: string; code: string; name: string; phone: string } };
const ST: Record<string, [string, string]> = { SUBMITTED: ["To verify", "#60a5fa"], APPROVED: ["Approved", "#4ade80"], REJECTED: ["Rejected", "#f87171"] };

export default function PaymentsPage() {
  const [status, setStatus] = useState("SUBMITTED");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [d, setD] = useState<{ payments: Pay[]; total: number; pageSize: number; counts: Record<string, number> } | null>(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page) }); if (status) p.set("status", status); if (q.trim()) p.set("q", q.trim());
    b2fApi(`/payments?${p}`).then(setD).catch((e) => setError(e.message));
  }, [status, q, page]);
  useEffect(() => { load(); }, [status, page]); // eslint-disable-line react-hooks/exhaustive-deps

  async function decide(p: Pay, approve: boolean) {
    setError(""); setOk("");
    let note = "";
    if (!approve) { note = prompt("Reason (sent to the freelancer):") ?? ""; if (!note.trim()) return; }
    else if (!confirm(`Approve ${money(p.amount, p.currency)} from ${p.freelancer.name} (${p.transactionId}) and open "${p.course}"?`)) return;
    try { await b2fApi(`/payments/${p.id}/${approve ? "approve" : "reject"}`, "POST", { note }); setOk(approve ? "Approved — course access opened and the freelancer was notified." : "Rejected — the freelancer was notified."); load(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <Page title="Payment verification" sub="Check the transaction ID and screenshot against your bank / UPI statement. Approving opens the course at once and notifies the freelancer.">
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {Object.entries(ST).map(([k, [l]]) => <button key={k} style={ui.chip(status === k)} onClick={() => { setStatus(k); setPage(1); }}>{l} ({d?.counts[k] ?? 0})</button>)}
        <button style={ui.chip(status === "")} onClick={() => { setStatus(""); setPage(1); }}>All</button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input style={{ ...ui.input, flex: 1, maxWidth: 360 }} placeholder="Transaction ID, name or mobile" value={q} onChange={(e) => setQ(e.target.value)} /><button style={ui.ghost}>Search</button>
      </form>
      {error && <div style={ui.err}>{error}</div>}{ok && <div style={ui.ok}>{ok}</div>}
      <div style={{ ...ui.card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["Submitted", "Freelancer", "Course", "Amount", "Transaction", "Screenshot", "Status", ""].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>
            {!d ? <tr><td style={ui.td} colSpan={8}>Loading…</td></tr> : d.payments.length === 0 ? <tr><td style={ui.td} colSpan={8}><span style={ui.muted}>Nothing here.</span></td></tr> : d.payments.map((p) => (
              <tr key={p.id}>
                <td style={ui.td}>{when(p.createdAt)}</td>
                <td style={ui.td}><b>{p.freelancer.code}</b><br />{p.freelancer.name}<br /><span style={ui.muted}>{p.freelancer.phone}</span></td>
                <td style={ui.td}>{p.course}</td>
                <td style={ui.td}><b>{money(p.amount, p.currency)}</b></td>
                <td style={ui.td}><code>{p.transactionId}</code><br /><span style={ui.muted}>{p.method}</span></td>
                <td style={ui.td}>{p.hasScreenshot && <button style={ui.ghost} onClick={() => openAdminFile(`/api/admin/b2f/payments/${p.id}/screenshot`).catch((e) => setError(e.message))}>View</button>}</td>
                <td style={ui.td}><Pill text={ST[p.status]?.[0] ?? p.status} color={ST[p.status]?.[1] ?? "#94a3b8"} />{p.reviewNote && <div style={ui.muted}>{p.reviewNote}</div>}{p.reviewedAt && <div style={ui.muted}>{p.reviewer ?? "Admin"} · {when(p.reviewedAt)}</div>}</td>
                <td style={ui.td}>{p.status === "SUBMITTED" && <div style={{ display: "flex", gap: 6 }}><button style={ui.btn} onClick={() => decide(p, true)}>Approve</button><button style={ui.ghost} onClick={() => decide(p, false)}>Reject</button></div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d && <Pager page={page} total={d.total} pageSize={d.pageSize} onPage={setPage} />}
    </Page>
  );
}
