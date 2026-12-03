"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import styles from "../visa.module.css";
import { API, TENANT_HEADERS, estimate, formatPrice, type VisaService } from "../visa";

const MAX_FILE = 8 * 1024 * 1024;
const MAX_FILES = 12;
const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";
const OTHER = "Other documents";

interface Done { reference: string; estimatedAmount: number | null; currency: string }

function ApplyForm() {
  const params = useSearchParams();
  const [services, setServices] = useState<VisaService[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [serviceId, setServiceId] = useState(params.get("service") ?? "");
  const [adults, setAdults] = useState(1);
  const [children, setChildren] = useState(0);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [travelDate, setTravelDate] = useState("");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    fetch(`${API}/api/visa/services`, { headers: TENANT_HEADERS })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { services: VisaService[] }) => setServices(d.services ?? []))
      .catch(() => { setServices([]); setLoadError("Couldn't load the visa list. Check your connection and refresh the page."); });
    try {
      const r = JSON.parse(localStorage.getItem("zb_signin") ?? "{}") as { country?: string; mobile?: string; name?: string };
      if (r.mobile) setPhone((p) => p || `${r.country ?? "+91"}${r.mobile}`);
      if (r.name) setName((n) => n || r.name!);
    } catch { /* nothing saved */ }
  }, []);

  const service = useMemo(() => services?.find((s) => s.id === serviceId) ?? null, [services, serviceId]);
  const slots = service ? [...service.requirements, OTHER] : [];
  const amount = service ? estimate(service, adults, children) : null;
  const fileCount = Object.values(files).reduce((n, l) => n + l.length, 0);

  function pick(slot: string, list: FileList | null) {
    setError("");
    const chosen = Array.from(list ?? []);
    const tooBig = chosen.find((f) => f.size > MAX_FILE);
    if (tooBig) { setError(`${tooBig.name} is larger than 8 MB. Take a smaller photo or compress the PDF.`); return; }
    setFiles((prev) => ({ ...prev, [slot]: chosen }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!service) return setError("Choose a visa service.");
    if (name.trim().length < 2) return setError("Enter the applicant's full name.");
    if (!phone.trim()) return setError("Enter your mobile number (WhatsApp).");
    if (!fileCount) return setError("Upload the documents listed for this visa.");
    if (fileCount > MAX_FILES) return setError(`Upload at most ${MAX_FILES} files in total.`);
    if (!agree) return setError("Please confirm the details and documents are correct.");
    const form = new FormData();
    form.set("serviceId", service.id);
    form.set("name", name.trim());
    form.set("phone", phone.trim());
    form.set("email", email.trim());
    form.set("adults", String(adults));
    form.set("children", String(children));
    form.set("travelDate", travelDate);
    form.set("notes", notes.trim());
    for (const [slot, list] of Object.entries(files)) for (const f of list) { form.append("files", f, f.name); form.append("labels", slot); }
    setBusy(true);
    try {
      const r = await fetch(`${API}/api/visa/apply`, { method: "POST", headers: TENANT_HEADERS, body: form });
      const d = await r.json().catch(() => ({})) as Partial<Done> & { error?: string };
      if (!r.ok || !d.reference) throw new Error(d.error ?? "Couldn't send your application. Please try again.");
      setDone({ reference: d.reference, estimatedAmount: d.estimatedAmount ?? null, currency: d.currency ?? "INR" });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send your application.");
    } finally { setBusy(false); }
  }

  if (done) {
    return (
      <div className={`${styles.panel} ${styles.success}`}>
        <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>Application received</h1>
        <p style={{ margin: 0, color: "#4a5b73" }}>Your reference number</p>
        <div className={styles.ref}>{done.reference}</div>
        <p style={{ color: "#33445c", fontSize: 15, lineHeight: 1.6 }}>
          Nothing has been charged. Our team will check your documents and contact you on WhatsApp to confirm the price and collect payment.
          {done.estimatedAmount != null && <> Price-list estimate: <b>{formatPrice(done.estimatedAmount, done.currency)}</b>.</>}
        </p>
        <div className={styles.cardActions} style={{ justifyContent: "center" }}>
          <a className={styles.primary} href={`/visa/status?ref=${encodeURIComponent(done.reference)}`}>Check status</a>
          <a className={styles.secondary} href="/visa">Back to visa services</a>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <a className={styles.back} href="/visa">← All visa services</a>
      <h1 style={{ margin: "0 0 16px", fontSize: 28, letterSpacing: "-.02em" }}>Apply for a visa</h1>
      {loadError && <div className={styles.error}>{loadError}</div>}

      <section className={styles.panel}>
        <h2>1. Visa</h2>
        <label className={styles.field}>Service
          <select value={serviceId} onChange={(e) => { setServiceId(e.target.value); setFiles({}); }} required disabled={!services}>
            <option value="">{services ? "Choose a visa service" : "Loading…"}</option>
            {services?.map((s) => <option key={s.id} value={s.id}>{s.country} – {s.name}{s.duration ? ` (${s.duration})` : ""}</option>)}
          </select>
        </label>
        <div className={styles.row}>
          <label className={styles.field}>Adults (12+)
            <select value={adults} onChange={(e) => setAdults(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </label>
          <label className={styles.field}>Children
            <select value={children} onChange={(e) => setChildren(Number(e.target.value))}>{[0, 1, 2, 3, 4, 5, 6, 7, 8].filter((n) => n + adults <= 9).map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </label>
        </div>
        {service && (
          <div className={styles.estimate}>
            <span>Price-list estimate</span>
            {amount != null ? <b>{formatPrice(amount, service.currency)}</b> : <span className={styles.onRequest}>Price on request</span>}
          </div>
        )}
      </section>

      <section className={styles.panel}>
        <h2>2. Your details</h2>
        <label className={styles.field}>Full name (as on passport)
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} required />
        </label>
        <div className={styles.row}>
          <label className={styles.field}>Mobile number (WhatsApp)
            <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="tel" placeholder="+91 98xxxxxxxx" required />
          </label>
          <label className={styles.field}>Email <span className={styles.hint}>optional</span>
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="email" maxLength={120} />
          </label>
        </div>
        <label className={styles.field}>Travel date <span className={styles.hint}>optional</span>
          <input value={travelDate} onChange={(e) => setTravelDate(e.target.value)} type="date" min={new Date().toISOString().slice(0, 10)} />
        </label>
        <label className={styles.field}>Anything we should know? <span className={styles.hint}>optional</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={1000} />
        </label>
      </section>

      <section className={styles.panel}>
        <h2>3. Documents</h2>
        {!service ? <p className={styles.hint}>Choose a visa service to see the documents needed.</p> : (
          <>
            <p className={styles.hint} style={{ marginTop: 0 }}>PDF or clear photos (JPG, PNG, HEIC), up to 8 MB each, {MAX_FILES} files in total. For several travellers, add each person&apos;s documents to the same box.</p>
            {slots.map((slot) => (
              <div key={slot} className={styles.upload}>
                <label>{slot}{slot === OTHER && <span className={styles.hint}>optional</span>}
                  <input type="file" accept={ACCEPT} multiple onChange={(e) => pick(slot, e.target.files)} />
                </label>
                {files[slot]?.length ? <ul className={styles.fileList}>{files[slot].map((f) => <li key={f.name + f.size}>✓ {f.name} ({Math.ceil(f.size / 1024)} KB)</li>)}</ul> : null}
              </div>
            ))}
          </>
        )}
      </section>

      {error && <div className={styles.error} role="alert">{error}</div>}
      <label className={styles.check}>
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>The details and documents are correct. I understand that no payment is taken now, the final price is confirmed by ZamraBooking, and the visa decision is made by the destination country.</span>
      </label>
      <button className={styles.primary} type="submit" disabled={busy || !services} style={{ width: "100%" }}>
        {busy ? "Sending your application…" : "Submit application"}
      </button>
    </form>
  );
}

export default function VisaApplyPage() {
  return (
    <main className={styles.page}><div className={styles.narrow}>
      <Suspense fallback={<p>Loading…</p>}><ApplyForm /></Suspense>
    </div></main>
  );
}
