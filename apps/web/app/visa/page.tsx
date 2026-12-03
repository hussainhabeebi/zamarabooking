import type { Metadata } from "next";
import styles from "./visa.module.css";
import { API, TENANT_HEADERS, formatPrice, type VisaService } from "./visa";
import { BUSINESS } from "../lib/business";

export const metadata: Metadata = {
  title: "Visa services – Dubai visit visa, Umrah visa | ZamraBooking",
  description: "Apply online for a Dubai (UAE) visit visa, Saudi Umrah visa and document services from Kerala. Upload your documents; our team confirms the price and processes your visa.",
  alternates: { canonical: "/visa" },
};

// The price list changes rarely; refreshed every minute.
export const revalidate = 60;

async function loadServices(): Promise<VisaService[]> {
  try {
    const r = await fetch(`${API}/api/visa/services`, { headers: TENANT_HEADERS, next: { revalidate: 60 } });
    if (!r.ok) return [];
    return ((await r.json()) as { services: VisaService[] }).services ?? [];
  } catch { return []; }
}

export default async function VisaPage() {
  const services = await loadServices();
  const countries = [...new Set(services.map((s) => s.country))];
  const wa = `${BUSINESS.whatsappHref}?text=${encodeURIComponent("Hi, I need help with a visa.")}`;
  return (
    <main className={styles.page}><div className={styles.container}>
      <header className={styles.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={styles.heroImage} src="/hero/dubai-skyline.webp" alt="" />
        <div className={styles.heroContent}>
          <h1>Visa services</h1>
          <p>Apply online for UAE visit visas, Saudi Umrah visas and document services. Upload your documents; we handle the rest.</p>
        </div>
      </header>

      <section className={styles.steps} aria-label="How it works">
        <div className={styles.step}><b>1. Apply</b>Choose a service and upload your documents.</div>
        <div className={styles.step}><b>2. We check</b>Our team checks your documents and confirms the price on WhatsApp.</div>
        <div className={styles.step}><b>3. Pay</b>Pay only after we confirm. Nothing is charged when you apply.</div>
        <div className={styles.step}><b>4. Receive</b>Get updates on WhatsApp and email until your visa is ready.</div>
      </section>

      {services.length === 0 ? (
        <div className={styles.note}>Visa services are being updated. Please <a href={wa}>message us on WhatsApp</a> and our team will help you.</div>
      ) : countries.map((country) => (
        <section key={country} aria-labelledby={`c-${country}`}>
          <h2 id={`c-${country}`} className={styles.country}>{country}</h2>
          <div className={styles.grid}>
            {services.filter((s) => s.country === country).map((s) => (
              <article key={s.id} className={styles.card}>
                <span className={`${styles.badge} ${s.category === "DOCUMENT" ? styles.badgeDoc : ""}`}>{s.category === "DOCUMENT" ? "Document service" : "Visa"}</span>
                <h3>{s.name}</h3>
                <div className={styles.meta}>{s.duration && <span>⏱ Processing: {s.duration}</span>}</div>
                {s.adultPrice != null ? (
                  <div className={styles.price}>{formatPrice(s.adultPrice, s.currency)} <small>per adult{s.childPrice != null && s.childPrice !== s.adultPrice ? ` · child ${formatPrice(s.childPrice, s.currency)}` : ""}</small></div>
                ) : <div className={styles.onRequest}>Price on request</div>}
                {s.requirements.length > 0 && <div><div className={styles.hint}>Documents needed</div><ul className={styles.docs}>{s.requirements.map((d) => <li key={d}>{d}</li>)}</ul></div>}
                {s.notes && <p className={styles.hint}>{s.notes}</p>}
                <div className={styles.cardActions}>
                  <a className={styles.primary} href={`/visa/apply?service=${encodeURIComponent(s.id)}`}>Apply now</a>
                  <a className={styles.secondary} href={`${BUSINESS.whatsappHref}?text=${encodeURIComponent(`Hi, I have a question about the ${s.name}.`)}`}>Ask on WhatsApp</a>
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}

      <div className={styles.note}>
        Already applied? <a href="/visa/status">Check your application status</a>. Prices are per person and confirmed by our team before you pay.
        Visas are issued by the destination country; approval is at the embassy&apos;s or immigration authority&apos;s discretion.
      </div>
    </div></main>
  );
}
