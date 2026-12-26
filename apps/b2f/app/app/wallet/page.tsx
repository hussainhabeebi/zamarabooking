"use client";
import Link from "next/link";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";
import { API, TENANT, api, fmtDate, fmtDateTime, getToken, moneyExact as money } from "../../../lib/api";

type Txn = { id: string; type: string; amount: number; balanceAfter: number; requestId: string | null; note: string | null; createdAt: string };
type Topup = { id: string; amount: number; transactionId: string; status: string; reviewNote: string | null; createdAt: string; reviewedAt: string | null };
type Wallet = { balance: number; currency: string; upiId: string; payQuotes: boolean; min: number; max: number; note: string; statement: Txn[]; topups: Topup[] };

const TXN_LABEL: Record<string, string> = { TOPUP: "UPI top-up", BOOKING: "Fare paid", REFUND: "Refund", ADJUSTMENT: "Adjustment by ZAMRA" };
const PAYEE = "ZAMRA TRAVELS";

/** UPI deep link (also the QR content). The UPI ID is not percent-encoded: some UPI apps reject "%40". */
const upiLink = (vpa: string, amount: number, note: string) =>
  `upi://pay?pa=${vpa}&pn=${encodeURIComponent(PAYEE)}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;

export default function WalletPage() {
  const [w, setW] = useState<Wallet | null>(null);
  const [error, setError] = useState("");
  const [amount, setAmount] = useState("");
  const [qr, setQr] = useState("");
  const [utr, setUtr] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => { api<Wallet>("/api/b2f/wallet").then(setW).catch((e) => setError(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("amount");
    if (q && Number(q) > 0) setAmount(String(Math.ceil(Number(q))));
  }, []);

  const amt = Number(amount);
  const valid = !!w && Number.isFinite(amt) && amt >= w.min && amt <= w.max;
  const link = w?.upiId && valid ? upiLink(w.upiId, amt, w.note) : "";
  useEffect(() => {
    if (!link) { setQr(""); return; }
    let live = true;
    QRCode.toDataURL(link, { width: 260, margin: 1, errorCorrectionLevel: "M" }).then((d) => { if (live) setQr(d); }).catch(() => setQr(""));
    return () => { live = false; };
  }, [link]);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(""); setDone("");
    if (!valid) { setError(`Enter an amount between ${money(w!.min)} and ${money(w!.max)}.`); return; }
    if (!file) { setError("Please choose the payment screenshot."); return; }
    setBusy(true);
    const fd = new FormData();
    fd.set("amount", String(amt)); fd.set("transactionId", utr); fd.set("screenshot", file);
    try {
      const res = await fetch(`${API}/api/b2f/wallet/topups`, { method: "POST", body: fd, headers: { "x-tenant-slug": TENANT, Authorization: `Bearer ${getToken()}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? `Upload failed (${res.status})`);
      setDone(`We received your top-up of ${money(amt)} (UTR ${utr.toUpperCase()}). It is added to your wallet as soon as our team verifies it; you will be told on WhatsApp.`);
      setAmount(""); setUtr(""); setFile(null); (e.target as HTMLFormElement).reset(); load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  if (!w) return error ? <div className="banner bad">{error}</div> : <p className="muted">Loading…</p>;
  const pending = w.topups.filter((t) => t.status === "SUBMITTED");
  return (
    <>
      <div className="page-head"><div><h1>My Wallet</h1><p>Top up by UPI QR with no extra charges.{w.payQuotes ? " Approved fare quotes are paid from your wallet." : ""}</p></div></div>
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div className="card">
          <div className="small muted">Wallet balance</div>
          <div style={{ fontSize: 34, fontWeight: 800 }}>{money(w.balance, w.currency)}</div>
          {pending.length > 0 && <p className="small muted" style={{ margin: "6px 0 0" }}>{money(pending.reduce((n, t) => n + t.amount, 0))} waiting for verification ({pending.length} top-up{pending.length > 1 ? "s" : ""})</p>}
          {w.payQuotes && <p className="tiny muted" style={{ marginBottom: 0 }}>When ZAMRA quotes a fare, approve it from <Link href="/app/bookings">Booking Requests</Link> and the fare is paid from this balance.</p>}
        </div>

        <form className="card form" onSubmit={submit}>
          <h2 style={{ margin: 0 }}>Add money by UPI</h2>
          {!w.upiId ? <div className="banner warn small">UPI top-up is not set up yet. Please contact the ZAMRA team.</div> : <>
            <label className="field">1. Amount (₹)<input type="number" inputMode="numeric" min={w.min} max={w.max} step="1" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={`Minimum ${w.min}`} required /></label>
            {valid ? (
              <div style={{ textAlign: "center", background: "#f8fafc", borderRadius: 12, padding: 12 }}>
                <div className="small"><b>2. Scan with any UPI app</b> (GPay, PhonePe, Paytm, BHIM…)</div>
                {qr ? <img src={qr} alt={`UPI QR code to pay ${money(amt)}`} width={220} height={220} style={{ margin: "8px auto", display: "block" }} /> : <p className="small muted">Preparing the QR code…</p>}
                <div style={{ fontSize: 22, fontWeight: 800 }}>{money(amt)}</div>
                <div className="small">Pay to <b>{PAYEE}</b> · UPI ID <b>{w.upiId}</b>{" "}
                  <button type="button" className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(w.upiId).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}>{copied ? "Copied" : "Copy"}</button></div>
                <div className="tiny muted">Note: {w.note}</div>
                <a className="btn sm" href={link} style={{ marginTop: 8 }}>Open UPI app (on this phone)</a>
              </div>
            ) : <p className="small muted">Enter the amount to see the QR code.</p>}
            <label className="field">3. UTR / transaction ID (12 digits, from your UPI app)<input required minLength={6} maxLength={30} value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="e.g. 431245678901" /></label>
            <label className="field">4. Payment screenshot (JPG, PNG or PDF, up to 5 MB)<input type="file" required accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
            {error && <div className="banner bad small">{error}</div>}
            {done && <div className="banner ok small">{done}</div>}
            <button className="btn accent" disabled={busy || !valid}>{busy ? "Sending…" : "Submit top-up"}</button>
            <p className="tiny muted" style={{ margin: 0 }}>Pay the exact amount shown. No convenience fee is charged on UPI top-ups.</p>
          </>}
        </form>
      </div>

      {w.topups.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>My top-ups</h2>
          <div className="table-wrap"><table className="t"><thead><tr><th>Date</th><th>Amount</th><th>UTR</th><th>Status</th></tr></thead>
            <tbody>{w.topups.map((t) => <tr key={t.id}><td>{fmtDate(t.createdAt)}</td><td>{money(t.amount)}</td><td>{t.transactionId}</td>
              <td><span className={`badge ${t.status === "APPROVED" ? "ok" : t.status === "REJECTED" ? "bad" : "info"}`}>{t.status === "SUBMITTED" ? "Being verified" : t.status === "APPROVED" ? "Added" : "Rejected"}</span>
                {t.reviewNote && <div className="tiny muted">{t.reviewNote}</div>}</td></tr>)}</tbody></table></div>
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        <h2>Statement</h2>
        {w.statement.length === 0 ? <p className="small muted">No transactions yet.</p> : (
          <div className="table-wrap"><table className="t"><thead><tr><th>Date</th><th>Details</th><th style={{ textAlign: "right" }}>Amount</th><th style={{ textAlign: "right" }}>Balance</th></tr></thead>
            <tbody>{w.statement.map((t) => <tr key={t.id}>
              <td className="small">{fmtDateTime(t.createdAt)}</td>
              <td><b className="small">{TXN_LABEL[t.type] ?? t.type}</b>{t.note && <div className="tiny muted">{t.note}</div>}{t.requestId && <Link className="tiny" href={`/app/bookings/${t.requestId}`}>View request</Link>}</td>
              <td style={{ textAlign: "right", fontWeight: 700, color: t.amount < 0 ? "#b91c1c" : "#15803d" }}>{t.amount < 0 ? "−" : "+"}{money(Math.abs(t.amount))}</td>
              <td style={{ textAlign: "right" }}>{money(t.balanceAfter)}</td>
            </tr>)}</tbody></table></div>
        )}
      </div>
    </>
  );
}
