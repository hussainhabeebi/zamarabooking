// Visa and document services (docs/visa.md). The website shows the price list from visa_services; a
// customer applies with their documents; staff process it in Admin → Visa and the customer gets each
// status change by WhatsApp / email. No online payment: staff confirm the price, then collect it.
import { and, asc, eq } from "drizzle-orm";
import { visaServices, type VisaServiceSnapshot } from "@zamrabooking/db/schema";
import type { Db } from "@zamrabooking/db";

export const VISA_STATUSES = ["NEW", "IN_PROGRESS", "DOCS_NEEDED", "APPROVED", "REJECTED", "CANCELLED"] as const;
export type VisaStatus = (typeof VISA_STATUSES)[number];

export const VISA_STATUS_LABEL: Record<VisaStatus, string> = {
  NEW: "Received", IN_PROGRESS: "In progress", DOCS_NEEDED: "More documents needed",
  APPROVED: "Approved", REJECTED: "Rejected", CANCELLED: "Cancelled",
};

export const VISA_FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
export const VISA_MAX_FILE = 8 * 1024 * 1024;
export const VISA_MAX_FILES = 12;
export const VISA_APPLY_PER_IP_HOUR = 10;
export const VISA_STATUS_PER_IP_HOUR = 30;
export const VISA_MAX_TRAVELLERS = 9;

/** The client's first price list (their sheet, Dec 2026). Added from Admin → Visa → "Add starter list". */
export const STARTER_SERVICES: Omit<VisaServiceSnapshot, "currency">[] = [
  { country: "UAE", category: "VISA", name: "Dubai visit visa – 30 days", duration: "1–2 days", adultPrice: null, childPrice: null,
    requirements: ["Passport copy", "Photo", "Passport cover page"] },
  { country: "UAE", category: "VISA", name: "Dubai visit visa – 60 days", duration: "1–2 days", adultPrice: null, childPrice: null,
    requirements: ["Passport copy", "Photo", "Passport cover page"] },
  { country: "Saudi Arabia", category: "VISA", name: "Umrah visa", duration: "1–2 days", adultPrice: 12800, childPrice: 12800,
    requirements: ["Passport copy", "Iqama copy"] },
  { country: "Saudi Arabia", category: "DOCUMENT", name: "Apostille", duration: "10–15 days", adultPrice: 1500, childPrice: 1500,
    requirements: ["Certificate", "Passport copy"] },
];

/** Short reference shown to the customer, e.g. VZ-7K3P9Q (no 0/O/1/I to avoid confusion). */
export function visaReference(random: () => number = Math.random): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(random() * alphabet.length)];
  return `VZ-${s}`;
}

/** Price-list estimate; null when either needed price is "on request". */
export function estimateVisaAmount(s: Pick<VisaServiceSnapshot, "adultPrice" | "childPrice">, adults: number, children: number): number | null {
  if (adults > 0 && s.adultPrice == null) return null;
  if (children > 0 && (s.childPrice ?? s.adultPrice) == null) return null;
  return adults * (s.adultPrice ?? 0) + children * (s.childPrice ?? s.adultPrice ?? 0);
}

export const num = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));

export type VisaServiceRow = typeof visaServices.$inferSelect;

export function serviceView(r: VisaServiceRow) {
  return {
    id: r.id, country: r.country, category: r.category, name: r.name, duration: r.duration,
    adultPrice: num(r.adultPrice), childPrice: num(r.childPrice), currency: r.currency,
    requirements: r.requirements ?? [], notes: r.notes, sortOrder: r.sortOrder, active: r.active,
  };
}

export function snapshotOf(r: VisaServiceRow): VisaServiceSnapshot {
  const v = serviceView(r);
  return { country: v.country, category: v.category, name: v.name, duration: v.duration, adultPrice: v.adultPrice, childPrice: v.childPrice, currency: v.currency, requirements: v.requirements };
}

export async function listServices(db: Db, tenantId: string, onlyActive: boolean) {
  const rows = await db.select().from(visaServices)
    .where(onlyActive ? and(eq(visaServices.tenantId, tenantId), eq(visaServices.active, true)) : eq(visaServices.tenantId, tenantId))
    .orderBy(asc(visaServices.sortOrder), asc(visaServices.country), asc(visaServices.name));
  return rows.map(serviceView);
}

/** Free text from the form: no control characters or angle brackets, trimmed and capped. */
export function cleanText(v: unknown, max: number): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Customer message for a status change (WhatsApp text; the email uses the same lines). */
export function statusMessage(a: { name: string; reference: string; service: VisaServiceSnapshot; status: VisaStatus; adminNote?: string | null; quotedAmount?: number | null; currency: string },
  money: (n: number, c: string) => string) {
  const lines = [
    `Hi ${a.name}, your ${a.service.name} application ${a.reference} with ZamraBooking: ${VISA_STATUS_LABEL[a.status]}.`,
  ];
  if (a.quotedAmount != null) lines.push(`Amount: ${money(a.quotedAmount, a.currency)}.`);
  if (a.adminNote) lines.push(a.adminNote);
  lines.push(`Check your application: https://zamrabooking.com/visa/status?ref=${a.reference}`);
  return lines.join("\n");
}
