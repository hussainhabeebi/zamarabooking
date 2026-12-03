"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import styles from "../visa.module.css";
import { API, STATUS_STYLE, TENANT_HEADERS, formatPrice } from "../visa";

interface Status {
  reference: string; status: string; statusLabel: string;
  service: { country: string; name: string; duration: string | null };
  adults: number; children: number; travelDate: string | null;
  estimatedAmount: number | null; quotedAmount: number | null; currency: string;
  adminNote: string | null; documents: number; createdAt: string; updatedAt: string;
}

const date = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

function StatusLookup() {
  const params = useSearchParams();
  const [ref, setRef] = useState(params.get("ref") ?? "");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<Status | null>(null);

  useEffect(() => {
    try {
      const r = JSON.parse(localStorage.getItem("zb_signin") ?? "{}") as { country?: string; mobile?: string };
      if (r.mobile) setPhone((p) => p || `${r.country ?? "+91"}${r.mobile}`);
    } catch { /* nothing saved */ }
  }, []);

  async function lookup(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setData(null); setBusy(true);
    try {
      const q = new URLSearchParams({ ref: ref.trim().toUpperCase(), phone: phone.trim() });
      const r = await fetch(`${API}/api/visa/status?${q}`, { headers: TENANT_HEADERS });
      const d = await r.json().catch(() => ({})) as Status & { error?: string };
      if (!r.ok) throw new Error(d.error ?? "Couldn't find the application.");
      setData(d);
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't find the application."); }
    finally { setBusy(false); }
  }

  const st = data ? STATUS_STYLE[data.status] ?? STATUS_STYLE.NEW : null;
  const price = data?.quotedAmount ?? data?.estimatedAmount ?? null;
  return (
    <>
      <a className={styles.back} href="/visa">← Visa services</a>
      <h1 style={{ margin: "0 0 16px", fontSize: 28, letterSpacing: "-.02em" }}>Visa application status</h1>
      <form className={styles.panel} onSubmit={lookup}>
        <div className={styles.row}>
          <label className={styles.field}>Reference number
            <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="VZ-XXXXXX" autoCapitalize="characters" maxLength={9} required />
          </label>
          <label className={styles.field}>Mobile number you applied with
            <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel" required />
          </label>
        </div>
        {error && <div className={styles.error} role="alert">{error}</div>}
        <button className={styles.primary} type="submit" disabled={busy}>{busy ? "Checking…" : "Check status"}</button>
      </form>

      {data && st && (
        <section className={styles.panel} aria-live="polite">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <h2 style={{ margin: 0 }}>{data.reference}</h2>
            <span className={styles.status} style={{ background: st.bg, color: st.fg }}>{data.statusLabel}</span>
          </div>
          <div className={styles.facts}>
            <div><small>Visa</small><strong>{data.service.country} – {data.service.name}</strong></div>
            <div><small>Travellers</small><strong>{data.adults} adult{data.adults === 1 ? "" : "s"}{data.children ? `, ${data.children} child${data.children === 1 ? "" : "ren"}` : ""}</strong></div>
            {data.travelDate && <div><small>Travel date</small><strong>{date(data.travelDate)}</strong></div>}
            <div><small>{data.quotedAmount != null ? "Price confirmed" : "Price-list estimate"}</small><strong>{price != null ? formatPrice(price, data.currency) : "To be confirmed"}</strong></div>
            <div><small>Documents received</small><strong>{data.documents}</strong></div>
            <div><small>Applied / updated</small><strong>{date(data.createdAt)} / {date(data.updatedAt)}</strong></div>
          </div>
          {data.adminNote && <div className={styles.adminNote}><b>Message from our team:</b> {data.adminNote}</div>}
          <p className={styles.hint} style={{ marginTop: 14 }}>Questions? Reply on WhatsApp with your reference number.</p>
        </section>
      )}
    </>
  );
}

export default function VisaStatusPage() {
  return (
    <main className={styles.page}><div className={styles.narrow}>
      <Suspense fallback={<p>Loading…</p>}><StatusLookup /></Suspense>
    </div></main>
  );
}
