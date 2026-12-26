"use client";
// Admin → ZAMRA B2F → Wallet: UPI top-ups to verify (UTR + screenshot), freelancer balances,
// statements and adjustments. Refunds of wallet-paid fares are on the booking request.
import { useCallback, useEffect, useState } from "react";
import { money, ui } from "../../../../lib/ui";
import { Page, Pager, Pill, b2fApi, openAdminFile, when } from "../../../../lib/b2f";

type Fl = { id: string; code: string; name: string; phone: string };
type Topup = { id: string; amount: number; transactionId: string; status: string; reviewNote: string | null; reviewer: string | null; reviewedAt: string | null;
  createdAt: string; hasScreenshot: boolean; freelancer: Fl };
type Txn = { id: string; type: string; amount: number; balanceAfter: number; requestId: string | null; note: string | null; createdAt: string };
const ST: Record<string, [string, string]> = { SUBMITTED: ["To verify", "#60a5fa"], APPROVED: ["Added", "#4ade80"], REJECTED: ["Rejected", "#f87171"] };
const TXN: Record<string, string> = { TOPUP: "UPI top-up", BOOKING: "Fare paid", REFUND: "Refund", ADJUSTMENT: "Adjustment" };

export default function B2fWalletPage() {
  const [tab, setTab] = useState<"topups" | "balances">("topups");
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  return (
    <Page title="B2F wallet & top-ups" sub="Freelancers top up by UPI QR. Check each UTR and screenshot against the bank statement before approving: approving adds the money to their wallet at once. Approved fare quotes are paid from the wallet.">
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        <button style={ui.chip(tab === "topups")} onClick={() => setTab("topups")}>Top-ups</button>
        <button style={ui.chip(tab === "balances")} onClick={() => setTab("balances")}>Balances & statements</button>
      </div>
      {error && <div style={ui.err}>{error}</div>}{ok && <div style={ui.ok}>{ok}</div>}
      {tab === "topups" ? <Topups setError={setError} setOk={setOk} /> : <Balances setError={setError} setOk={setOk} />}
    </Page>
  );
}

function Topups({ setError, setOk }: { setError: (s: string) => void; setOk: (s: string) => void }) {
  const [status, setStatus] = useState("SUBMITTED");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [d, setD] = useState<{ topups: Topup[]; total: number; pageSize: number; counts: Record<string, number> } | null>(null);
  const load = useCallback(() => {
    const p = new URLSearchParams({ page: String(page) }); if (status) p.set("status", status); if (q.trim()) p.set("q", q.trim());
    b2fApi(`/wallet/topups?${p}`).then(setD).catch((e) => setError(e.message));
  }, [status, q, page, setError]);
  useEffect(() => { load(); }, [status, page]); // eslint-disable-line react-hooks/exhaustive-deps

  async function decide(t: Topup, approve: boolean) {
    setError(""); setOk("");
    let note = "", amount: string | null = String(t.amount);
    if (!approve) { note = prompt("Reason (sent to the freelancer):") ?? ""; if (!note.trim()) return; }
    else {
      amount = prompt(`Amount received in the bank for UTR ${t.transactionId} (${t.freelancer.name} entered ${money(t.amount, "INR")}):`, String(t.amount));
      if (amount === null) return;
      if (!(Number(amount) > 0)) { setError("Enter the amount received."); return; }
    }
    try {
      const r = await b2fApi(`/wallet/topups/${t.id}/${approve ? "approve" : "reject"}`, "POST", approve ? { amount: Number(amount) } : { note });
      setOk(approve ? `Added ${money(Number(amount), "INR")} to ${t.freelancer.name}'s wallet (balance ${money(r.balance ?? 0, "INR")}). The freelancer was notified.` : "Rejected — the freelancer was notified.");
      load();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {Object.entries(ST).map(([k, [l]]) => <button key={k} style={ui.chip(status === k)} onClick={() => { setStatus(k); setPage(1); }}>{l} ({d?.counts[k] ?? 0})</button>)}
        <button style={ui.chip(status === "")} onClick={() => { setStatus(""); setPage(1); }}>All</button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input style={{ ...ui.input, flex: 1, maxWidth: 360 }} placeholder="UTR, name or mobile" value={q} onChange={(e) => setQ(e.target.value)} /><button style={ui.ghost}>Search</button>
      </form>
      <div style={{ ...ui.card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["Submitted", "Freelancer", "Amount", "UTR", "Screenshot", "Status", ""].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>
            {!d ? <tr><td style={ui.td} colSpan={7}>Loading…</td></tr> : d.topups.length === 0 ? <tr><td style={ui.td} colSpan={7}><span style={ui.muted}>Nothing here.</span></td></tr> : d.topups.map((t) => (
              <tr key={t.id}>
                <td style={ui.td}>{when(t.createdAt)}</td>
                <td style={ui.td}><b>{t.freelancer.code}</b><br />{t.freelancer.name}<br /><span style={ui.muted}>{t.freelancer.phone}</span></td>
                <td style={ui.td}><b>{money(t.amount, "INR")}</b></td>
                <td style={ui.td}><code>{t.transactionId}</code></td>
                <td style={ui.td}>{t.hasScreenshot && <button style={ui.ghost} onClick={() => openAdminFile(`/api/admin/b2f/wallet/topups/${t.id}/screenshot`).catch((e) => setError(e.message))}>View</button>}</td>
                <td style={ui.td}><Pill text={ST[t.status]?.[0] ?? t.status} color={ST[t.status]?.[1] ?? "#94a3b8"} />{t.reviewNote && <div style={ui.muted}>{t.reviewNote}</div>}{t.reviewedAt && <div style={ui.muted}>{t.reviewer ?? "Admin"} · {when(t.reviewedAt)}</div>}</td>
                <td style={ui.td}>{t.status === "SUBMITTED" && <div style={{ display: "flex", gap: 6 }}><button style={ui.btn} onClick={() => decide(t, true)}>Approve</button><button style={ui.ghost} onClick={() => decide(t, false)}>Reject</button></div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d && <Pager page={page} total={d.total} pageSize={d.pageSize} onPage={setPage} />}
    </>
  );
}

function Balances({ setError, setOk }: { setError: (s: string) => void; setOk: (s: string) => void }) {
  const [q, setQ] = useState("");
  const [d, setD] = useState<{ total: number; wallets: { freelancer: Fl; balance: number; updatedAt: string }[] } | null>(null);
  const [open, setOpen] = useState<{ freelancer: Fl; balance: number; statement: Txn[] } | null>(null);
  const load = useCallback(() => { b2fApi(`/wallet/balances${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`).then(setD).catch((e) => setError(e.message)); }, [q, setError]);
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (id: string) => b2fApi(`/freelancers/${id}/wallet`).then(setOpen).catch((e) => setError(e.message));

  async function adjust(f: Fl) {
    setError(""); setOk("");
    const a = prompt(`Adjust ${f.name}'s wallet. Positive adds, negative deducts (e.g. 500 or -500):`);
    if (!a) return;
    const note = prompt("Reason (the freelancer sees it in their statement):");
    if (!note?.trim()) return;
    try { const r = await b2fApi(`/freelancers/${f.id}/wallet/adjust`, "POST", { amount: Number(a), note }); setOk(`Done. ${f.name}'s balance is ${money(r.balance, "INR")}.`); load(); show(f.id); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); load(); }} style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
        <input style={{ ...ui.input, flex: 1, maxWidth: 360 }} placeholder="Name or mobile" value={q} onChange={(e) => setQ(e.target.value)} /><button style={ui.ghost}>Search</button>
        {d && <span style={ui.muted}>Total held in wallets: <b>{money(d.total, "INR")}</b></span>}
      </form>
      <div style={{ ...ui.card, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["Freelancer", "Balance", "Last change", ""].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>
            {!d ? <tr><td style={ui.td} colSpan={4}>Loading…</td></tr> : d.wallets.length === 0 ? <tr><td style={ui.td} colSpan={4}><span style={ui.muted}>No wallets yet.</span></td></tr> : d.wallets.map((w) => (
              <tr key={w.freelancer.id}>
                <td style={ui.td}><b>{w.freelancer.code}</b> · {w.freelancer.name}<br /><span style={ui.muted}>{w.freelancer.phone}</span></td>
                <td style={ui.td}><b>{money(w.balance, "INR")}</b></td>
                <td style={ui.td}>{when(w.updatedAt)}</td>
                <td style={ui.td}><div style={{ display: "flex", gap: 6 }}><button style={ui.ghost} onClick={() => show(w.freelancer.id)}>Statement</button><button style={ui.ghost} onClick={() => adjust(w.freelancer)}>Adjust</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <div style={{ ...ui.card, marginTop: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0 }}>{open.freelancer.code} · {open.freelancer.name} — {money(open.balance, "INR")}</h3>
            <button style={ui.ghost} onClick={() => setOpen(null)}>Close</button>
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8 }}>
            <thead><tr>{["Date", "Type", "Details", "Amount", "Balance"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{open.statement.length === 0 ? <tr><td style={ui.td} colSpan={5}><span style={ui.muted}>No transactions.</span></td></tr> : open.statement.map((t) => (
              <tr key={t.id}>
                <td style={ui.td}>{when(t.createdAt)}</td>
                <td style={ui.td}>{TXN[t.type] ?? t.type}</td>
                <td style={ui.td}>{t.note}{t.requestId && <> · <a href={`/b2f/bookings?id=${t.requestId}`}>request</a></>}</td>
                <td style={{ ...ui.td, color: t.amount < 0 ? "#f87171" : "#4ade80", fontWeight: 700 }}>{t.amount < 0 ? "−" : "+"}{money(Math.abs(t.amount), "INR")}</td>
                <td style={ui.td}>{money(t.balanceAfter, "INR")}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}
