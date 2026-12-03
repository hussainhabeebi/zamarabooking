// Admin → Visa (docs/visa.md): the price list shown on the website, and customer applications with their
// documents. STAFF need the "visa" section (lib/admin-access.ts).
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, count, desc, eq, like, or } from "drizzle-orm";
import { visaApplications, visaServices } from "@zamrabooking/db/schema";
import type { Env, Variables } from "../../types.js";
import { audit } from "../../lib/agent-program.js";
import { emailShell, escapeHtml, money, notifyCustomer } from "../../lib/customer-notify.js";
import { STARTER_SERVICES, VISA_STATUSES, VISA_STATUS_LABEL, listServices, num, serviceView, statusMessage, type VisaStatus } from "../../lib/visa.js";

export const visaAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const invalid = (r: { success: boolean; error?: { issues: { message: string }[] } }, c: any) => {
  if (!r.success) return c.json({ error: r.error?.issues[0]?.message ?? "Check the form" }, 400);
};
const price = z.union([z.number().min(0).max(10_000_000), z.null()]).optional();
const serviceSchema = z.object({
  country:      z.string().trim().min(2).max(60),
  category:     z.enum(["VISA", "DOCUMENT"]).default("VISA"),
  name:         z.string().trim().min(2).max(100),
  duration:     z.string().trim().max(40).nullable().optional(),
  adultPrice:   price,
  childPrice:   price,
  currency:     z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("INR"),
  requirements: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  notes:        z.string().trim().max(500).nullable().optional(),
  sortOrder:    z.number().int().min(0).max(9999).default(0),
  active:       z.boolean().default(true),
});
const dec = (v: number | null | undefined) => (v == null ? null : v.toFixed(2));

// ── Price list ───────────────────────────────────────────────────────────────

visaAdminRoutes.get("/services", async (c) => c.json({ services: await listServices(c.get("db"), c.get("tenantId"), false) }));

visaAdminRoutes.post("/services", zValidator("json", serviceSchema, invalid), async (c) => {
  const b = c.req.valid("json");
  const tenantId = c.get("tenantId");
  const [row] = await c.get("db").insert(visaServices).values({
    tenantId, country: b.country, category: b.category, name: b.name, duration: b.duration ?? null,
    adultPrice: dec(b.adultPrice), childPrice: dec(b.childPrice), currency: b.currency, requirements: b.requirements,
    notes: b.notes ?? null, sortOrder: b.sortOrder, active: b.active,
  }).returning();
  await audit(c.get("db"), { tenantId, userId: c.get("userId"), action: "VISA_SERVICE_ADDED", entity: "VisaService", entityId: row.id, after: b });
  return c.json({ service: serviceView(row) }, 201);
});

visaAdminRoutes.patch("/services/:id", zValidator("json", serviceSchema.partial(), invalid), async (c) => {
  const b = c.req.valid("json");
  const tenantId = c.get("tenantId");
  const db = c.get("db");
  const [before] = await db.select().from(visaServices).where(and(eq(visaServices.id, c.req.param("id")), eq(visaServices.tenantId, tenantId))).limit(1);
  if (!before) return c.json({ error: "Service not found" }, 404);
  const set: Record<string, unknown> = { updatedAt: new Date() };
  for (const k of ["country", "category", "name", "duration", "currency", "requirements", "notes", "sortOrder", "active"] as const) if (b[k] !== undefined) set[k] = b[k];
  if (b.adultPrice !== undefined) set.adultPrice = dec(b.adultPrice);
  if (b.childPrice !== undefined) set.childPrice = dec(b.childPrice);
  const [row] = await db.update(visaServices).set(set).where(eq(visaServices.id, before.id)).returning();
  await audit(db, { tenantId, userId: c.get("userId"), action: "VISA_SERVICE_UPDATED", entity: "VisaService", entityId: before.id, before: serviceView(before), after: b });
  return c.json({ service: serviceView(row) });
});

// The client's first price list, added once (only while the list is empty).
visaAdminRoutes.post("/services/starter", async (c) => {
  const tenantId = c.get("tenantId");
  const db = c.get("db");
  const [{ n }] = await db.select({ n: count() }).from(visaServices).where(eq(visaServices.tenantId, tenantId));
  if (n > 0) return c.json({ error: "The price list already has services" }, 409);
  await db.insert(visaServices).values(STARTER_SERVICES.map((s, i) => ({
    tenantId, country: s.country, category: s.category, name: s.name, duration: s.duration,
    adultPrice: dec(s.adultPrice), childPrice: dec(s.childPrice), currency: "INR", requirements: s.requirements, sortOrder: (i + 1) * 10,
  })));
  await audit(db, { tenantId, userId: c.get("userId"), action: "VISA_SERVICES_STARTER", entity: "VisaService", after: { count: STARTER_SERVICES.length } });
  return c.json({ services: await listServices(db, tenantId, false) }, 201);
});

// ── Applications ─────────────────────────────────────────────────────────────

const PAGE = 50;

function appView(a: typeof visaApplications.$inferSelect) {
  return {
    id: a.id, reference: a.reference, service: a.service, adults: a.adults, children: a.children, travelDate: a.travelDate,
    name: a.name, phone: a.phone, email: a.email, notes: a.notes,
    attachments: a.attachments.map(({ key, name, type, size, label }) => ({ key, name, type, size, label })),
    status: a.status, statusLabel: VISA_STATUS_LABEL[a.status as VisaStatus] ?? a.status,
    estimatedAmount: num(a.estimatedAmount), quotedAmount: num(a.quotedAmount), currency: a.currency,
    adminNote: a.adminNote, internalNote: a.internalNote, createdAt: a.createdAt, updatedAt: a.updatedAt,
  };
}

visaAdminRoutes.get("/applications", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const status = c.req.query("status") ?? "";
  const q = (c.req.query("q") ?? "").trim().slice(0, 60);
  const page = Math.max(1, Math.trunc(Number(c.req.query("page") ?? 1)) || 1);
  const conds = [eq(visaApplications.tenantId, tenantId)];
  if ((VISA_STATUSES as readonly string[]).includes(status)) conds.push(eq(visaApplications.status, status));
  if (q) {
    const p = `%${q.replace(/[%_]/g, "")}%`;
    conds.push(or(like(visaApplications.reference, p.toUpperCase()), like(visaApplications.name, p), like(visaApplications.phone, p), like(visaApplications.email, p.toLowerCase()))!);
  }
  const where = and(...conds);
  const [rows, [{ total }], counts] = await Promise.all([
    db.select().from(visaApplications).where(where).orderBy(desc(visaApplications.createdAt)).limit(PAGE).offset((page - 1) * PAGE),
    db.select({ total: count() }).from(visaApplications).where(where),
    db.select({ status: visaApplications.status, n: count() }).from(visaApplications).where(eq(visaApplications.tenantId, tenantId)).groupBy(visaApplications.status),
  ]);
  return c.json({
    applications: rows.map(appView), total, page, pageSize: PAGE,
    counts: Object.fromEntries(counts.map((r: { status: string; n: number }) => [r.status, r.n])),
  });
});

async function loadApp(c: any) {
  const [a] = await c.get("db").select().from(visaApplications)
    .where(and(eq(visaApplications.id, c.req.param("id")), eq(visaApplications.tenantId, c.get("tenantId")))).limit(1);
  return a as typeof visaApplications.$inferSelect | undefined;
}

visaAdminRoutes.get("/applications/:id", async (c) => {
  const a = await loadApp(c);
  return a ? c.json({ application: appView(a) }) : c.json({ error: "Application not found" }, 404);
});

visaAdminRoutes.patch("/applications/:id", zValidator("json", z.object({
  status:       z.enum(VISA_STATUSES).optional(),
  adminNote:    z.string().trim().max(1000).nullable().optional(),
  internalNote: z.string().trim().max(2000).nullable().optional(),
  quotedAmount: z.union([z.number().min(0).max(10_000_000), z.null()]).optional(),
  notify:       z.boolean().default(true),   // send the customer the new status by WhatsApp / email
}), invalid), async (c) => {
  const b = c.req.valid("json");
  const a = await loadApp(c);
  if (!a) return c.json({ error: "Application not found" }, 404);
  const db = c.get("db");
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (b.status !== undefined) set.status = b.status;
  if (b.adminNote !== undefined) set.adminNote = b.adminNote || null;
  if (b.internalNote !== undefined) set.internalNote = b.internalNote || null;
  if (b.quotedAmount !== undefined) set.quotedAmount = dec(b.quotedAmount);
  const [row] = await db.update(visaApplications).set(set).where(eq(visaApplications.id, a.id)).returning();
  await audit(db, { tenantId: a.tenantId, userId: c.get("userId"), action: "VISA_APPLICATION_UPDATED", entity: "VisaApplication", entityId: a.id,
    before: { status: a.status, quotedAmount: num(a.quotedAmount), adminNote: a.adminNote }, after: { status: row.status, quotedAmount: num(row.quotedAmount), adminNote: row.adminNote } });

  const changed = row.status !== a.status || (row.adminNote ?? "") !== (a.adminNote ?? "") || num(row.quotedAmount) !== num(a.quotedAmount);
  let notified = false;
  if (b.notify && changed) {
    const text = statusMessage({ name: row.name, reference: row.reference, service: row.service, status: row.status as VisaStatus,
      adminNote: row.adminNote, quotedAmount: num(row.quotedAmount), currency: row.currency }, money);
    const sent = await notifyCustomer(c.env, db, a.tenantId, {
      email: row.email, phone: row.phone, category: "general",
      subject: `${row.service.name} ${row.reference}: ${VISA_STATUS_LABEL[row.status as VisaStatus] ?? row.status}`,
      html: emailShell("Visa application update", text.split("\n").map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
        { label: "Check status", href: `https://zamrabooking.com/visa/status?ref=${row.reference}` }),
      whatsapp: text,
    }).catch(() => ({ email: false, whatsapp: false }));
    notified = sent.email || sent.whatsapp;
  }
  return c.json({ application: appView(row), notified });
});

visaAdminRoutes.get("/applications/:id/file", async (c) => {
  const a = await loadApp(c);
  const key = c.req.query("key") ?? "";
  const file = a?.attachments.find((f) => f.key === key);
  const obj = file ? await c.env.DOCUMENTS_R2.get(file.key) : null;
  if (!file || !obj) return c.json({ error: "File not found" }, 404);
  return new Response(obj.body as unknown as BodyInit, {
    headers: { "Content-Type": file.type, "Content-Disposition": `inline; filename="${file.name.replace(/["\r\n]/g, "")}"`, "Cache-Control": "private, no-store" },
  });
});

