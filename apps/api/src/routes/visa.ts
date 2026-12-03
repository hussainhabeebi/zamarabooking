// Public visa routes (docs/visa.md): the price list, applying with documents, and a status check by
// reference + mobile number. No payment here; staff confirm the price and collect it.
import { Hono, type Context } from "hono";
import { and, eq } from "drizzle-orm";
import { visaApplications, visaServices, type VisaAttachment } from "@zamrabooking/db/schema";
import type { Env, Variables } from "../types.js";
import { normalizePhone } from "../lib/customer-otp.js";
import { emailShell, escapeHtml, money, notifyCustomer } from "../lib/customer-notify.js";
import { getEmailSettings, sendMail } from "../lib/email.js";
import {
  VISA_APPLY_PER_IP_HOUR, VISA_FILE_TYPES, VISA_MAX_FILE, VISA_MAX_FILES, VISA_MAX_TRAVELLERS, VISA_STATUS_LABEL,
  VISA_STATUS_PER_IP_HOUR, cleanText, estimateVisaAmount, listServices, num, snapshotOf, visaReference, type VisaStatus,
} from "../lib/visa.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
export const visaRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const ip = (c: Ctx) => c.req.header("cf-connecting-ip") ?? "unknown";

async function overLimit(c: Ctx, name: string, limit: number) {
  const key = `visa_rl:${name}:${c.get("tenantId")}:${ip(c)}:${new Date().toISOString().slice(0, 13)}`;
  const used = Number(await c.env.SESSIONS_KV.get(key).catch(() => null) ?? 0);
  if (used >= limit) return true;
  await c.env.SESSIONS_KV.put(key, String(used + 1), { expirationTtl: 3700 }).catch(() => {});
  return false;
}

visaRoutes.get("/services", async (c) => {
  const services = await listServices(c.get("db"), c.get("tenantId"), true);
  return c.json({ services: services.map(({ sortOrder: _s, active: _a, ...s }) => s) }, 200, { "Cache-Control": "public, max-age=60" });
});

visaRoutes.post("/apply", async (c) => {
  if (await overLimit(c, "apply", VISA_APPLY_PER_IP_HOUR)) return c.json({ error: "Too many applications from this connection. Please try again in an hour or contact us on WhatsApp." }, 429);
  let form: FormData;
  try { form = await c.req.formData(); } catch { return c.json({ error: "Send the form with its documents" }, 400); }
  const db = c.get("db");
  const tenantId = c.get("tenantId");

  const serviceId = cleanText(form.get("serviceId"), 60);
  const [svc] = serviceId ? await db.select().from(visaServices)
    .where(and(eq(visaServices.id, serviceId), eq(visaServices.tenantId, tenantId), eq(visaServices.active, true))).limit(1) : [];
  if (!svc) return c.json({ error: "Choose a visa service" }, 400);

  const name = cleanText(form.get("name"), 80);
  if (name.length < 2) return c.json({ error: "Enter the applicant's full name" }, 400);
  const phone = normalizePhone(String(form.get("phone") ?? ""));
  if (!phone) return c.json({ error: "Enter a valid mobile number" }, 400);
  const emailRaw = cleanText(form.get("email"), 120).toLowerCase();
  const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : null;
  if (emailRaw && !email) return c.json({ error: "Check the email address" }, 400);
  const adults = Math.trunc(Number(form.get("adults") ?? 1));
  const children = Math.trunc(Number(form.get("children") ?? 0));
  if (!(adults >= 0 && children >= 0 && adults + children >= 1 && adults + children <= VISA_MAX_TRAVELLERS)) {
    return c.json({ error: `Choose 1 to ${VISA_MAX_TRAVELLERS} travellers` }, 400);
  }
  const travelDateRaw = cleanText(form.get("travelDate"), 10);
  const travelDate = /^\d{4}-\d{2}-\d{2}$/.test(travelDateRaw) ? travelDateRaw : null;
  const notes = cleanText(form.get("notes"), 1000) || null;

  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  const labels = form.getAll("labels").map((l) => cleanText(l, 60));
  if (!files.length) return c.json({ error: "Upload the documents listed for this visa" }, 400);
  if (files.length > VISA_MAX_FILES) return c.json({ error: `Upload at most ${VISA_MAX_FILES} files` }, 400);
  const bad = files.find((f) => !VISA_FILE_TYPES.includes(f.type) || f.size > VISA_MAX_FILE);
  if (bad) return c.json({ error: `${bad.name}: upload a PDF or photo (JPG, PNG, WEBP, HEIC) under 8 MB` }, 400);

  const service = snapshotOf(svc);
  let reference = visaReference();
  for (let i = 0; i < 3; i++) {
    const [dup] = await db.select({ id: visaApplications.id }).from(visaApplications)
      .where(and(eq(visaApplications.tenantId, tenantId), eq(visaApplications.reference, reference))).limit(1);
    if (!dup) break;
    reference = visaReference();
  }

  const attachments: VisaAttachment[] = [];
  for (const [i, f] of files.entries()) {
    const safe = f.name.replace(/[^\w.-]+/g, "_").slice(-80) || "file";
    const key = `visa-applications/${tenantId}/${reference}/${crypto.randomUUID()}-${safe}`;
    await c.env.DOCUMENTS_R2.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: f.type } });
    attachments.push({ key, name: f.name.slice(0, 120), type: f.type, size: f.size, label: labels[i] || "Document" });
  }

  const estimate = estimateVisaAmount(service, adults, children);
  const [row] = await db.insert(visaApplications).values({
    tenantId, reference, serviceId: svc.id, service, adults, children, travelDate, name, phone, email, notes, attachments,
    estimatedAmount: estimate == null ? null : estimate.toFixed(2), currency: service.currency,
  }).returning({ id: visaApplications.id });

  // Confirmation to the customer, and an email to the operations inbox (Admin → Settings → Email).
  const priceLine = estimate == null ? "Our team will confirm the price." : `Estimated price: ${money(estimate, service.currency)} (confirmed by our team).`;
  const work = (async () => {
    await notifyCustomer(c.env, db, tenantId, {
      email, phone, category: "general", idempotencyKey: `visa-received:${reference}`,
      subject: `We received your ${service.name} application – ${reference}`,
      html: emailShell("Visa application received", `<p>Hi ${escapeHtml(name)},</p><p>We received your <b>${escapeHtml(service.name)}</b> application <b>${reference}</b> for ${adults + children} traveller(s).</p><p>${escapeHtml(priceLine)} No payment is taken yet: our team will check your documents and contact you on WhatsApp to confirm and collect payment.</p>`,
        { label: "Check status", href: `https://zamrabooking.com/visa/status?ref=${reference}` }),
      whatsapp: `Hi ${name}, we received your ${service.name} application ${reference} (${adults + children} traveller(s)). ${priceLine} Our team will check your documents and contact you to confirm and collect payment.`,
    }).catch(() => {});
    const s = await getEmailSettings(c.env, tenantId).catch(() => null);
    if (s?.bccOps) {
      await sendMail(c.env, db, tenantId, {
        to: s.bccOps, category: "admin", subject: `New visa application ${reference} – ${service.name}`,
        html: emailShell("New visa application", `<p><b>${escapeHtml(service.name)}</b> (${escapeHtml(service.country)}) – ${reference}</p><p>${escapeHtml(name)} · ${escapeHtml(phone)}${email ? ` · ${escapeHtml(email)}` : ""}<br>${adults} adult(s), ${children} child(ren)${travelDate ? ` · travel ${travelDate}` : ""}<br>${attachments.length} document(s) uploaded.</p>`,
          { label: "Open in Admin", href: "https://admin.zamrabooking.com/visa" }),
      }).catch(() => {});
    }
  })();
  try { c.executionCtx.waitUntil(work); } catch { await work; }

  return c.json({ ok: true, id: row.id, reference, estimatedAmount: estimate, currency: service.currency }, 201);
});

// Status by reference + the mobile number used to apply (both must match).
visaRoutes.get("/status", async (c) => {
  if (await overLimit(c, "status", VISA_STATUS_PER_IP_HOUR)) return c.json({ error: "Too many tries. Please try again later." }, 429);
  const reference = cleanText(c.req.query("ref"), 12).toUpperCase();
  const phone = normalizePhone(c.req.query("phone") ?? "");
  if (!/^VZ-[A-Z0-9]{6}$/.test(reference) || !phone) return c.json({ error: "Enter your reference (VZ-…) and the mobile number you applied with" }, 400);
  const [a] = await c.get("db").select().from(visaApplications)
    .where(and(eq(visaApplications.tenantId, c.get("tenantId")), eq(visaApplications.reference, reference), eq(visaApplications.phone, phone))).limit(1);
  if (!a) return c.json({ error: "No application found with this reference and mobile number" }, 404);
  return c.json({
    reference: a.reference, status: a.status, statusLabel: VISA_STATUS_LABEL[a.status as VisaStatus] ?? a.status,
    service: { country: a.service.country, name: a.service.name, duration: a.service.duration },
    adults: a.adults, children: a.children, travelDate: a.travelDate,
    estimatedAmount: num(a.estimatedAmount), quotedAmount: num(a.quotedAmount), currency: a.currency,
    adminNote: a.adminNote, documents: a.attachments.length, createdAt: a.createdAt, updatedAt: a.updatedAt,
  });
});
