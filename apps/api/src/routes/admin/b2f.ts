// Admin → ZAMRA B2F (docs/b2f.md). Staff section "b2f" (lib/admin-access.ts); website settings need a full admin.
//   /dashboard · /freelancers (registration, ranking, mode 2) · /mentors · /courses (+ classes, assignments,
//   submissions) · /materials · /enrollments · /payments (verification) · /bookings (ticketing desk)
//   /customers · /posters (fare + marketing) · /notifications · /reports · /enquiries · /settings
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, desc, eq, gte, inArray, isNull, like, or, sql, type SQL } from "drizzle-orm";
import {
  b2fAssignments, b2fBookingEvents, b2fBookingRequests, b2fClasses, b2fCourses, b2fCustomers, b2fEnquiries, b2fEnrollments,
  b2fFreelancers, b2fMaterials, b2fMentors, b2fNotifications, b2fPayments, b2fPosters, b2fRankHistory, b2fSubmissions, b2fWallets, b2fWalletTopups, users,
} from "@zamrabooking/db/schema";
import { applyWalletTxn, requestPayment, roundMoney, walletBalance, walletStatement } from "../../lib/b2f-wallet.js";
import type { Env, Variables } from "../../types.js";
import { pbkdf2HashPassword } from "../auth.js";
import { normalizePhone } from "../../lib/customer-otp.js";
import {
  BOOKING_MODES, DEFAULT_SETTINGS, EMPTY_SCORES, FREELANCER_STATUSES, MATERIAL_TYPES, MAX_MATERIAL, MAX_POSTER, OPEN_REQUEST_STATUSES,
  REQUEST_STATUSES, REQUEST_STATUS_KEYS, SCORE_KEYS, SCORE_LABEL, STAR_KEYS, STAR_LEVELS, addBookingEvent, clean, cleanMultiline,
  freelancerCode, getB2fSettings, isEmail, levelForScore, measuredScores, normalizeScores, notifyFreelancer, overallScore, requestCode,
  requestStatusLabel, saveB2fSettings, slugify, starLabel, type B2fSettings, type StarLevel,
} from "../../lib/b2f.js";

type E = { Bindings: Env; Variables: Variables };
type Ctx = Context<E>;
export const b2fAdminRoutes = new Hono<E>();

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const page = (c: Ctx) => Math.max(1, Number(c.req.query("page") ?? 1) | 0);
const PAGE = 50;
async function body(c: Ctx): Promise<Record<string, unknown>> { try { return await c.req.json(); } catch { return {}; } }
const tid = (c: Ctx) => c.get("tenantId");
const staffId = (c: Ctx) => c.get("userId") ?? null;
function when(v: unknown): Date | null {
  if (!v) return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}
function csv(rows: (string | number | null | undefined)[][]) {
  return rows.map((r) => r.map((v) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\n");
}

type Freelancer = typeof b2fFreelancers.$inferSelect;
function freelancerOut(f: Freelancer) {
  const scores = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
  const { passwordHash: _p, ...rest } = f;
  return { ...rest, freelancerCode: freelancerCode(f.freelancerNo), starLabel: starLabel(f.starLevel), scores, overall: overallScore(scores) };
}
async function freelancer(c: Ctx, id: string) {
  const [f] = await c.get("db").select().from(b2fFreelancers).where(and(eq(b2fFreelancers.id, id), eq(b2fFreelancers.tenantId, tid(c)))).limit(1);
  if (!f) throw new HTTPException(404, { message: "Freelancer not found" });
  return f;
}

// ── Dashboard ───────────────────────────────────────────────────────────────

b2fAdminRoutes.get("/dashboard", async (c) => {
  const db = c.get("db");
  const t = tid(c);
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const [fl, pay, revenue, reqs, enq, upcoming, recentReg, levels, topups] = await Promise.all([
    db.select({ status: b2fFreelancers.status, n: sql<number>`count(*)` }).from(b2fFreelancers).where(eq(b2fFreelancers.tenantId, t)).groupBy(b2fFreelancers.status),
    db.select({ n: sql<number>`count(*)` }).from(b2fPayments).where(and(eq(b2fPayments.tenantId, t), eq(b2fPayments.status, "SUBMITTED"))),
    db.select({ total: sql<number>`coalesce(sum(${b2fPayments.amount}), 0)`, month: sql<number>`coalesce(sum(case when ${b2fPayments.reviewedAt} >= ${monthStart.toISOString()} then ${b2fPayments.amount} else 0 end), 0)` })
      .from(b2fPayments).where(and(eq(b2fPayments.tenantId, t), eq(b2fPayments.status, "APPROVED"))),
    db.select({ status: b2fBookingRequests.status, n: sql<number>`count(*)` }).from(b2fBookingRequests).where(eq(b2fBookingRequests.tenantId, t)).groupBy(b2fBookingRequests.status),
    db.select({ n: sql<number>`count(*)` }).from(b2fEnquiries).where(and(eq(b2fEnquiries.tenantId, t), eq(b2fEnquiries.status, "NEW"))),
    db.select({ id: b2fClasses.id, title: b2fClasses.title, scheduledAt: b2fClasses.scheduledAt, course: b2fCourses.title }).from(b2fClasses)
      .innerJoin(b2fCourses, eq(b2fCourses.id, b2fClasses.courseId)).where(and(eq(b2fClasses.tenantId, t), gte(b2fClasses.scheduledAt, new Date()))).orderBy(asc(b2fClasses.scheduledAt)).limit(5),
    db.select().from(b2fFreelancers).where(eq(b2fFreelancers.tenantId, t)).orderBy(desc(b2fFreelancers.createdAt)).limit(5),
    db.select({ level: b2fFreelancers.starLevel, n: sql<number>`count(*)` }).from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, t), eq(b2fFreelancers.status, "ACTIVE"))).groupBy(b2fFreelancers.starLevel),
    db.select({ n: sql<number>`count(*)` }).from(b2fWalletTopups).where(and(eq(b2fWalletTopups.tenantId, t), eq(b2fWalletTopups.status, "SUBMITTED"))),
  ]);
  const by = Object.fromEntries(reqs.map((r) => [r.status, Number(r.n)]));
  return c.json({
    freelancers: Object.fromEntries(fl.map((r) => [r.status, Number(r.n)])),
    pendingPayments: Number(pay[0]?.n ?? 0),
    pendingTopups: Number(topups[0]?.n ?? 0),
    revenue: { total: Number(revenue[0]?.total ?? 0), month: Number(revenue[0]?.month ?? 0) },
    bookings: by, openBookings: OPEN_REQUEST_STATUSES.reduce((a, s) => a + (by[s] ?? 0), 0),
    newEnquiries: Number(enq[0]?.n ?? 0), upcoming, recentRegistrations: recentReg.map(freelancerOut),
    levels: STAR_LEVELS.map((l) => ({ ...l, count: Number(levels.find((x) => x.level === l.key)?.n ?? 0) })),
  });
});

// ── Freelancers (registration management, ranking, booking mode) ────────────

b2fAdminRoutes.get("/freelancers", async (c) => {
  const db = c.get("db");
  const q = clean(c.req.query("q"), 60);
  const status = c.req.query("status");
  const level = c.req.query("level");
  const mode = c.req.query("mode");
  const conds: SQL[] = [eq(b2fFreelancers.tenantId, tid(c))];
  if (status) conds.push(eq(b2fFreelancers.status, status));
  if (level) conds.push(eq(b2fFreelancers.starLevel, level));
  if (mode) conds.push(eq(b2fFreelancers.bookingMode, mode));
  if (q) {
    const m = /^zb2f\s*(\d+)$/i.exec(q.replace(/[-\s]/g, ""));
    conds.push(m ? eq(b2fFreelancers.freelancerNo, Number(m[1])) : or(like(b2fFreelancers.name, `%${q}%`), like(b2fFreelancers.phone, `%${q}%`), like(b2fFreelancers.email, `%${q}%`), like(b2fFreelancers.city, `%${q}%`))!);
  }
  const p = page(c);
  const [rows, total, counts] = await Promise.all([
    db.select().from(b2fFreelancers).where(and(...conds)).orderBy(desc(b2fFreelancers.createdAt)).limit(PAGE).offset((p - 1) * PAGE),
    db.select({ n: sql<number>`count(*)` }).from(b2fFreelancers).where(and(...conds)),
    db.select({ status: b2fFreelancers.status, n: sql<number>`count(*)` }).from(b2fFreelancers).where(eq(b2fFreelancers.tenantId, tid(c))).groupBy(b2fFreelancers.status),
  ]);
  return c.json({ freelancers: rows.map(freelancerOut), total: Number(total[0]?.n ?? 0), pageSize: PAGE, counts: Object.fromEntries(counts.map((r) => [r.status, Number(r.n)])) });
});

b2fAdminRoutes.get("/freelancers/:id", async (c) => {
  const db = c.get("db");
  const f = await freelancer(c, c.req.param("id"));
  const [enrollments, payments, bookings, customers, history, measured] = await Promise.all([
    db.select({ e: b2fEnrollments, title: b2fCourses.title }).from(b2fEnrollments).innerJoin(b2fCourses, eq(b2fCourses.id, b2fEnrollments.courseId)).where(eq(b2fEnrollments.freelancerId, f.id)),
    db.select({ p: b2fPayments, course: b2fCourses.title }).from(b2fPayments).innerJoin(b2fCourses, eq(b2fCourses.id, b2fPayments.courseId)).where(eq(b2fPayments.freelancerId, f.id)).orderBy(desc(b2fPayments.createdAt)),
    db.select({ status: b2fBookingRequests.status, n: sql<number>`count(*)` }).from(b2fBookingRequests).where(eq(b2fBookingRequests.freelancerId, f.id)).groupBy(b2fBookingRequests.status),
    db.select({ n: sql<number>`count(*)` }).from(b2fCustomers).where(eq(b2fCustomers.freelancerId, f.id)),
    db.select({ h: b2fRankHistory, by: users.name }).from(b2fRankHistory).leftJoin(users, eq(users.id, b2fRankHistory.changedBy)).where(eq(b2fRankHistory.freelancerId, f.id)).orderBy(desc(b2fRankHistory.createdAt)).limit(30),
    measuredScores(db, tid(c), f.id, f.scores ? normalizeScores(f.scores) : null),
  ]);
  return c.json({
    freelancer: freelancerOut(f),
    enrollments: enrollments.map(({ e, title }) => ({ ...e, title, completed: e.completedClasses?.length ?? 0 })),
    payments: payments.map(({ p, course }) => ({ ...p, course, amount: Number(p.amount) })),
    bookings: Object.fromEntries(bookings.map((r) => [r.status, Number(r.n)])), customers: Number(customers[0]?.n ?? 0),
    rankHistory: history.map(({ h, by }) => ({ ...h, by, fromLabel: h.fromLevel ? starLabel(h.fromLevel) : null, toLabel: starLabel(h.toLevel) })),
    measured, suggestedLevel: levelForScore(overallScore(measured)),
  });
});

/** Status (approve / suspend / reject), star level + scores, mentor, booking mode (mode 2), note. */
b2fAdminRoutes.patch("/freelancers/:id", async (c) => {
  const db = c.get("db");
  const f = await freelancer(c, c.req.param("id"));
  const b = await body(c);
  const set: Partial<Freelancer> = { updatedAt: new Date() };
  const messages: { title: string; body: string; kind: string; link: string }[] = [];
  const code = freelancerCode(f.freelancerNo);
  const s = await getB2fSettings(c.env, tid(c));

  if (b.status !== undefined && b.status !== f.status) {
    if (!(FREELANCER_STATUSES as readonly string[]).includes(String(b.status))) return c.json({ error: "Unknown status" }, 400);
    set.status = String(b.status);
    if (set.status === "ACTIVE") messages.push({ kind: "ACCOUNT", link: "/app", title: f.status === "PENDING" ? "Your ZAMRA B2F account is approved" : "Your ZAMRA B2F account is active again",
      body: `Freelancer ID: ${code}. You can sign in now and start your training.` });
    if (set.status === "SUSPENDED") messages.push({ kind: "ACCOUNT", link: "/contact", title: "Your ZAMRA B2F account is on hold", body: "Please contact the ZAMRA B2F team for details." });
    if (set.status === "REJECTED") messages.push({ kind: "ACCOUNT", link: "/contact", title: "About your ZAMRA B2F registration", body: "We could not approve your registration at this time. Please contact us for details." });
  }
  if (b.mentorId !== undefined) set.mentorId = clean(b.mentorId, 60) || null;
  if (b.adminNote !== undefined) set.adminNote = cleanMultiline(b.adminNote, 2000) || null;
  for (const k of ["name", "city", "state"] as const) if (b[k] !== undefined) { const v = clean(b[k], 80); if (k === "name" && !v) return c.json({ error: "Name is required" }, 400); set[k] = v || null as never; }
  if (b.email !== undefined) { const v = clean(b.email, 120).toLowerCase(); if (v && !isEmail(v)) return c.json({ error: "Invalid email" }, 400); set.email = v || null; }
  if (b.phone !== undefined) { const v = normalizePhone(String(b.phone)); if (!v) return c.json({ error: "Invalid mobile number" }, 400); set.phone = v; }
  if (b.bookingMode !== undefined && b.bookingMode !== f.bookingMode) {
    if (!(BOOKING_MODES as readonly string[]).includes(String(b.bookingMode))) return c.json({ error: "Unknown booking mode" }, 400);
    set.bookingMode = String(b.bookingMode);
    if (set.bookingMode === "DIRECT_APPROVED") messages.push({ kind: "DIRECT_ACCESS", link: "/app/bookings", title: "Direct booking access approved",
      body: `You can now book directly on the booking portal: ${s.bookingPortalUrl}. Our team will share your portal login.` });
    if (set.bookingMode === "DIRECT_REJECTED") messages.push({ kind: "DIRECT_ACCESS", link: "/app/ranking", title: "About your direct booking application",
      body: "Your application was not approved yet. Keep sending booking requests through ZAMRA; you can apply again later." });
  }
  let scores = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
  if (b.scores !== undefined) { scores = normalizeScores({ ...scores, ...(b.scores as object) }); set.scores = scores; }
  if (b.starLevel !== undefined && b.starLevel !== f.starLevel) {
    if (!(STAR_KEYS as readonly string[]).includes(String(b.starLevel))) return c.json({ error: "Unknown level" }, 400);
    set.starLevel = String(b.starLevel);
  }
  try {
    await db.update(b2fFreelancers).set(set).where(eq(b2fFreelancers.id, f.id));
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) return c.json({ error: "Another freelancer already uses this mobile number." }, 409);
    throw err;
  }
  if (set.starLevel || b.scores !== undefined) {
    await db.insert(b2fRankHistory).values({ id: crypto.randomUUID(), tenantId: tid(c), freelancerId: f.id, fromLevel: f.starLevel, toLevel: set.starLevel ?? f.starLevel,
      scores, note: clean(b.rankNote, 300) || null, changedBy: staffId(c) });
    if (set.starLevel) {
      const up = STAR_KEYS.indexOf(set.starLevel as StarLevel) > STAR_KEYS.indexOf(f.starLevel as StarLevel);
      messages.push({ kind: "RANKING", link: "/app/ranking", title: up ? `Congratulations! You are now ${starLabel(set.starLevel)}` : `Your ranking is now ${starLabel(set.starLevel)}`,
        body: `Your ZAMRA B2F star ranking changed from ${starLabel(f.starLevel)} to ${starLabel(set.starLevel)}.${clean(b.rankNote, 300) ? `\n${clean(b.rankNote, 300)}` : ""}` });
    }
  }
  const updated = await freelancer(c, f.id);
  c.executionCtx.waitUntil(Promise.all(messages.map((m) => notifyFreelancer(c.env, db, tid(c), updated, m))));
  return c.json({ freelancer: freelancerOut(updated) });
});

/** A temporary password, sent to the freelancer by WhatsApp / email and shown once to staff. */
b2fAdminRoutes.post("/freelancers/:id/reset-password", async (c) => {
  const f = await freelancer(c, c.req.param("id"));
  const temporary = `Zb2f-${Array.from(crypto.getRandomValues(new Uint8Array(4))).map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  await c.get("db").update(b2fFreelancers).set({ passwordHash: await pbkdf2HashPassword(temporary), updatedAt: new Date() }).where(eq(b2fFreelancers.id, f.id));
  c.executionCtx.waitUntil(notifyFreelancer(c.env, c.get("db"), tid(c), f, { kind: "ACCOUNT", link: "/login", title: "Your ZAMRA B2F password was reset",
    body: `Temporary password: ${temporary}\nSign in and change it from My Profile.` }));
  return c.json({ temporary });
});

/** Auto ranking: measured scores (customer service kept) and the level they suggest, for every active freelancer. */
b2fAdminRoutes.post("/rankings/recalculate", async (c) => {
  const db = c.get("db");
  const b = await body(c);
  const apply = b.apply === true;
  const rows = await db.select().from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tid(c)), eq(b2fFreelancers.status, "ACTIVE")));
  const out = [];
  for (const f of rows) {
    const current = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
    const measured = await measuredScores(db, tid(c), f.id, current);
    const suggested = levelForScore(overallScore(measured));
    out.push({ id: f.id, freelancerCode: freelancerCode(f.freelancerNo), name: f.name, current: f.starLevel, suggested, scores: measured, overall: overallScore(measured) });
    if (apply) {
      await db.update(b2fFreelancers).set({ scores: measured, updatedAt: new Date() }).where(eq(b2fFreelancers.id, f.id));
    }
  }
  return c.json({ results: out, applied: apply });
});

// ── Mentors ─────────────────────────────────────────────────────────────────

b2fAdminRoutes.get("/mentors", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(b2fMentors).where(eq(b2fMentors.tenantId, tid(c))).orderBy(asc(b2fMentors.name));
  const counts = await db.select({ m: b2fFreelancers.mentorId, n: sql<number>`count(*)` }).from(b2fFreelancers).where(eq(b2fFreelancers.tenantId, tid(c))).groupBy(b2fFreelancers.mentorId);
  return c.json({ mentors: rows.map((m) => ({ ...m, freelancers: Number(counts.find((x) => x.m === m.id)?.n ?? 0) })) });
});

function mentorInput(b: Record<string, unknown>) {
  const v: Partial<typeof b2fMentors.$inferInsert> = {};
  if (b.name !== undefined) v.name = clean(b.name, 80);
  if (b.phone !== undefined) v.phone = clean(b.phone, 20) || null;
  if (b.email !== undefined) v.email = clean(b.email, 120) || null;
  if (b.expertise !== undefined) v.expertise = clean(b.expertise, 200) || null;
  if (b.bio !== undefined) v.bio = cleanMultiline(b.bio, 2000) || null;
  if (b.isActive !== undefined) v.isActive = !!b.isActive;
  return v;
}
b2fAdminRoutes.post("/mentors", async (c) => {
  const v = mentorInput(await body(c));
  if (!v.name) return c.json({ error: "Name is required" }, 400);
  const id = crypto.randomUUID();
  await c.get("db").insert(b2fMentors).values({ ...v, name: v.name, id, tenantId: tid(c) });
  return c.json({ id });
});
b2fAdminRoutes.patch("/mentors/:id", async (c) => {
  const v = mentorInput(await body(c));
  if (v.name !== undefined && !v.name) return c.json({ error: "Name is required" }, 400);
  await c.get("db").update(b2fMentors).set(v).where(and(eq(b2fMentors.id, c.req.param("id")), eq(b2fMentors.tenantId, tid(c))));
  return c.json({ ok: true });
});
b2fAdminRoutes.delete("/mentors/:id", async (c) => {
  const db = c.get("db");
  await db.update(b2fFreelancers).set({ mentorId: null }).where(and(eq(b2fFreelancers.mentorId, c.req.param("id")), eq(b2fFreelancers.tenantId, tid(c))));
  await db.update(b2fCourses).set({ mentorId: null }).where(and(eq(b2fCourses.mentorId, c.req.param("id")), eq(b2fCourses.tenantId, tid(c))));
  await db.delete(b2fMentors).where(and(eq(b2fMentors.id, c.req.param("id")), eq(b2fMentors.tenantId, tid(c))));
  return c.json({ ok: true });
});

// ── Courses, classes, assignments ───────────────────────────────────────────

b2fAdminRoutes.get("/courses", async (c) => {
  const db = c.get("db");
  const rows = await db.select().from(b2fCourses).where(eq(b2fCourses.tenantId, tid(c))).orderBy(asc(b2fCourses.sortOrder), asc(b2fCourses.createdAt));
  const [classes, students] = await Promise.all([
    db.select({ id: b2fClasses.courseId, n: sql<number>`count(*)` }).from(b2fClasses).where(eq(b2fClasses.tenantId, tid(c))).groupBy(b2fClasses.courseId),
    db.select({ id: b2fEnrollments.courseId, status: b2fEnrollments.status, n: sql<number>`count(*)` }).from(b2fEnrollments).where(eq(b2fEnrollments.tenantId, tid(c))).groupBy(b2fEnrollments.courseId, b2fEnrollments.status),
  ]);
  return c.json({ courses: rows.map((x) => ({ ...x, price: Number(x.price), classes: Number(classes.find((k) => k.id === x.id)?.n ?? 0),
    students: Object.fromEntries(students.filter((s) => s.id === x.id).map((s) => [s.status, Number(s.n)])) })) });
});

function courseInput(b: Record<string, unknown>) {
  const v: Partial<typeof b2fCourses.$inferInsert> = {};
  if (b.title !== undefined) v.title = clean(b.title, 120);
  if (b.slug !== undefined) v.slug = slugify(String(b.slug ?? ""));
  if (b.summary !== undefined) v.summary = clean(b.summary, 300) || null;
  if (b.description !== undefined) v.description = cleanMultiline(b.description, 8000) || null;
  if (b.level !== undefined) v.level = clean(b.level, 40) || null;
  if (b.duration !== undefined) v.duration = clean(b.duration, 40) || null;
  if (b.price !== undefined) v.price = String(Math.max(0, Number(b.price) || 0));
  if (b.currency !== undefined) v.currency = clean(b.currency, 3).toUpperCase() || "INR";
  if (b.highlights !== undefined) v.highlights = (Array.isArray(b.highlights) ? b.highlights : String(b.highlights ?? "").split("\n")).map((x) => clean(x, 160)).filter(Boolean).slice(0, 20);
  if (b.mentorId !== undefined) v.mentorId = clean(b.mentorId, 60) || null;
  if (b.isPublished !== undefined) v.isPublished = !!b.isPublished;
  if (b.sortOrder !== undefined) v.sortOrder = Number(b.sortOrder) | 0;
  return v;
}
b2fAdminRoutes.post("/courses", async (c) => {
  const v = courseInput(await body(c));
  if (!v.title) return c.json({ error: "Title is required" }, 400);
  const id = crypto.randomUUID();
  try {
    await c.get("db").insert(b2fCourses).values({ ...v, title: v.title, slug: v.slug || slugify(v.title), id, tenantId: tid(c) });
  } catch (err) { if (/UNIQUE/i.test(String(err))) return c.json({ error: "Another course uses this web address (slug)." }, 409); throw err; }
  return c.json({ id });
});
b2fAdminRoutes.patch("/courses/:id", async (c) => {
  const v = courseInput(await body(c));
  if (v.title !== undefined && !v.title) return c.json({ error: "Title is required" }, 400);
  try {
    await c.get("db").update(b2fCourses).set({ ...v, updatedAt: new Date() }).where(and(eq(b2fCourses.id, c.req.param("id")), eq(b2fCourses.tenantId, tid(c))));
  } catch (err) { if (/UNIQUE/i.test(String(err))) return c.json({ error: "Another course uses this web address (slug)." }, 409); throw err; }
  return c.json({ ok: true });
});
b2fAdminRoutes.delete("/courses/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const [used] = await db.select({ n: sql<number>`count(*)` }).from(b2fEnrollments).where(eq(b2fEnrollments.courseId, id));
  if (Number(used?.n ?? 0) > 0) return c.json({ error: "Freelancers are enrolled in this course. Unpublish it instead." }, 409);
  await db.delete(b2fClasses).where(and(eq(b2fClasses.courseId, id), eq(b2fClasses.tenantId, tid(c))));
  await db.delete(b2fAssignments).where(and(eq(b2fAssignments.courseId, id), eq(b2fAssignments.tenantId, tid(c))));
  await db.delete(b2fCourses).where(and(eq(b2fCourses.id, id), eq(b2fCourses.tenantId, tid(c))));
  return c.json({ ok: true });
});

b2fAdminRoutes.get("/courses/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const [course] = await db.select().from(b2fCourses).where(and(eq(b2fCourses.id, id), eq(b2fCourses.tenantId, tid(c)))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const [classes, assignments, materials, students, subs] = await Promise.all([
    db.select().from(b2fClasses).where(eq(b2fClasses.courseId, id)).orderBy(asc(b2fClasses.sortOrder), asc(b2fClasses.scheduledAt)),
    db.select().from(b2fAssignments).where(eq(b2fAssignments.courseId, id)).orderBy(asc(b2fAssignments.dueAt)),
    db.select().from(b2fMaterials).where(and(eq(b2fMaterials.courseId, id), eq(b2fMaterials.tenantId, tid(c)))).orderBy(desc(b2fMaterials.createdAt)),
    db.select({ e: b2fEnrollments, f: b2fFreelancers }).from(b2fEnrollments).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fEnrollments.freelancerId)).where(eq(b2fEnrollments.courseId, id)).orderBy(desc(b2fEnrollments.createdAt)),
    db.select({ s: b2fSubmissions, name: b2fFreelancers.name, no: b2fFreelancers.freelancerNo }).from(b2fSubmissions)
      .innerJoin(b2fAssignments, eq(b2fAssignments.id, b2fSubmissions.assignmentId)).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fSubmissions.freelancerId))
      .where(eq(b2fAssignments.courseId, id)).orderBy(desc(b2fSubmissions.submittedAt)),
  ]);
  return c.json({
    course: { ...course, price: Number(course.price) }, classes, assignments, materials,
    students: students.map(({ e, f }) => ({ enrollmentId: e.id, status: e.status, completed: e.completedClasses?.length ?? 0, completedAt: e.completedAt, createdAt: e.createdAt,
      freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone } })),
    submissions: subs.map(({ s, name, no }) => ({ ...s, freelancer: `${freelancerCode(no)} · ${name}` })),
  });
});

function classInput(b: Record<string, unknown>) {
  const v: Partial<typeof b2fClasses.$inferInsert> = {};
  if (b.title !== undefined) v.title = clean(b.title, 160);
  if (b.description !== undefined) v.description = cleanMultiline(b.description, 4000) || null;
  if (b.kind !== undefined) v.kind = b.kind === "RECORDED" ? "RECORDED" : "LIVE";
  if (b.scheduledAt !== undefined) v.scheduledAt = when(b.scheduledAt);
  if (b.durationMin !== undefined) v.durationMin = Math.max(5, Math.min(600, Number(b.durationMin) | 0 || 60));
  if (b.meetingUrl !== undefined) v.meetingUrl = clean(b.meetingUrl, 500) || null;
  if (b.videoUrl !== undefined) v.videoUrl = clean(b.videoUrl, 500) || null;
  if (b.sortOrder !== undefined) v.sortOrder = Number(b.sortOrder) | 0;
  return v;
}
b2fAdminRoutes.post("/courses/:id/classes", async (c) => {
  const db = c.get("db");
  const courseId = c.req.param("id");
  const [course] = await db.select().from(b2fCourses).where(and(eq(b2fCourses.id, courseId), eq(b2fCourses.tenantId, tid(c)))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const b = await body(c);
  const v = classInput(b);
  if (!v.title) return c.json({ error: "Title is required" }, 400);
  const id = crypto.randomUUID();
  await db.insert(b2fClasses).values({ ...v, title: v.title, id, tenantId: tid(c), courseId });
  // "Class scheduled" goes to everyone with access (reminders follow automatically).
  if (b.notify !== false && v.scheduledAt) {
    const students = await db.select({ f: b2fFreelancers }).from(b2fEnrollments).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fEnrollments.freelancerId))
      .where(and(eq(b2fEnrollments.courseId, courseId), eq(b2fEnrollments.status, "ACTIVE")));
    const at = v.scheduledAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    c.executionCtx.waitUntil(Promise.all(students.map(({ f }) => notifyFreelancer(c.env, db, tid(c), f, {
      kind: "CLASS", link: `/app/courses/${courseId}`, email: false, onceKey: `b2f-class-new:${id}:${f.id}`,
      title: `New class scheduled: ${v.title}`, body: `${course.title} — ${v.title}\n${at}`,
    }))));
  }
  return c.json({ id });
});
b2fAdminRoutes.patch("/classes/:id", async (c) => {
  const v = classInput(await body(c));
  if (v.title !== undefined && !v.title) return c.json({ error: "Title is required" }, 400);
  // A new time means the reminders go again.
  if (v.scheduledAt !== undefined) Object.assign(v, { reminderDayAt: null, reminderHourAt: null });
  await c.get("db").update(b2fClasses).set(v).where(and(eq(b2fClasses.id, c.req.param("id")), eq(b2fClasses.tenantId, tid(c))));
  return c.json({ ok: true });
});
b2fAdminRoutes.delete("/classes/:id", async (c) => {
  await c.get("db").delete(b2fClasses).where(and(eq(b2fClasses.id, c.req.param("id")), eq(b2fClasses.tenantId, tid(c))));
  return c.json({ ok: true });
});

function assignmentInput(b: Record<string, unknown>) {
  const v: Partial<typeof b2fAssignments.$inferInsert> = {};
  if (b.title !== undefined) v.title = clean(b.title, 160);
  if (b.instructions !== undefined) v.instructions = cleanMultiline(b.instructions, 4000) || null;
  if (b.dueAt !== undefined) { v.dueAt = when(b.dueAt); v.reminderAt = null; }
  if (b.maxScore !== undefined) v.maxScore = Math.max(1, Math.min(1000, Number(b.maxScore) | 0 || 10));
  return v;
}
b2fAdminRoutes.post("/courses/:id/assignments", async (c) => {
  const [course] = await c.get("db").select({ id: b2fCourses.id }).from(b2fCourses).where(and(eq(b2fCourses.id, c.req.param("id")), eq(b2fCourses.tenantId, tid(c)))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const v = assignmentInput(await body(c));
  if (!v.title) return c.json({ error: "Title is required" }, 400);
  const id = crypto.randomUUID();
  await c.get("db").insert(b2fAssignments).values({ ...v, title: v.title, id, tenantId: tid(c), courseId: course.id });
  return c.json({ id });
});
b2fAdminRoutes.patch("/assignments/:id", async (c) => {
  const v = assignmentInput(await body(c));
  if (v.title !== undefined && !v.title) return c.json({ error: "Title is required" }, 400);
  await c.get("db").update(b2fAssignments).set(v).where(and(eq(b2fAssignments.id, c.req.param("id")), eq(b2fAssignments.tenantId, tid(c))));
  return c.json({ ok: true });
});
b2fAdminRoutes.delete("/assignments/:id", async (c) => {
  await c.get("db").delete(b2fSubmissions).where(and(eq(b2fSubmissions.assignmentId, c.req.param("id")), eq(b2fSubmissions.tenantId, tid(c))));
  await c.get("db").delete(b2fAssignments).where(and(eq(b2fAssignments.id, c.req.param("id")), eq(b2fAssignments.tenantId, tid(c))));
  return c.json({ ok: true });
});
b2fAdminRoutes.post("/submissions/:id/review", async (c) => {
  const db = c.get("db");
  const b = await body(c);
  const [row] = await db.select({ s: b2fSubmissions, a: b2fAssignments, f: b2fFreelancers }).from(b2fSubmissions)
    .innerJoin(b2fAssignments, eq(b2fAssignments.id, b2fSubmissions.assignmentId)).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fSubmissions.freelancerId))
    .where(and(eq(b2fSubmissions.id, c.req.param("id")), eq(b2fSubmissions.tenantId, tid(c)))).limit(1);
  if (!row) return c.json({ error: "Submission not found" }, 404);
  const score = Math.max(0, Math.min(row.a.maxScore, Number(b.score) | 0));
  const feedback = cleanMultiline(b.feedback, 2000) || null;
  await db.update(b2fSubmissions).set({ status: "REVIEWED", score, feedback, reviewedAt: new Date() }).where(eq(b2fSubmissions.id, row.s.id));
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), row.f, { kind: "ASSIGNMENT", link: `/app/courses/${row.a.courseId}`, email: false,
    title: `Assignment reviewed: ${row.a.title}`, body: `Score: ${score}/${row.a.maxScore}${feedback ? `\n${feedback}` : ""}` }));
  return c.json({ ok: true });
});

// ── Study materials ─────────────────────────────────────────────────────────

b2fAdminRoutes.get("/materials", async (c) => {
  const courseId = c.req.query("courseId");
  const conds: SQL[] = [eq(b2fMaterials.tenantId, tid(c))];
  if (courseId === "general") conds.push(isNull(b2fMaterials.courseId)); else if (courseId) conds.push(eq(b2fMaterials.courseId, courseId));
  const rows = await c.get("db").select({ m: b2fMaterials, course: b2fCourses.title }).from(b2fMaterials).leftJoin(b2fCourses, eq(b2fCourses.id, b2fMaterials.courseId))
    .where(and(...conds)).orderBy(desc(b2fMaterials.createdAt));
  return c.json({ materials: rows.map(({ m, course }) => ({ ...m, course })) });
});

/** Multipart: title, kind, courseId (empty = everyone), url or file. */
b2fAdminRoutes.post("/materials", async (c) => {
  const db = c.get("db");
  let form: FormData;
  try { form = await c.req.formData(); } catch { return c.json({ error: "Send the form" }, 400); }
  const title = clean(form.get("title"), 160);
  const kind = ["PDF", "VIDEO", "LINK", "DOC", "IMAGE"].includes(String(form.get("kind"))) ? String(form.get("kind")) : "PDF";
  const courseId = clean(form.get("courseId"), 60) || null;
  const url = clean(form.get("url"), 500) || null;
  const file = form.get("file");
  if (!title) return c.json({ error: "Title is required" }, 400);
  if (courseId) {
    const [course] = await db.select({ id: b2fCourses.id }).from(b2fCourses).where(and(eq(b2fCourses.id, courseId), eq(b2fCourses.tenantId, tid(c)))).limit(1);
    if (!course) return c.json({ error: "Course not found" }, 404);
  }
  const id = crypto.randomUUID();
  let fileKey: string | null = null, fileName: string | null = null, fileType: string | null = null;
  if (file instanceof File && file.size) {
    if (!MATERIAL_TYPES.includes(file.type)) return c.json({ error: "Upload a PDF, Word, PowerPoint, image or MP4 file." }, 400);
    if (file.size > MAX_MATERIAL) return c.json({ error: "The file is larger than 50 MB. Upload the video elsewhere and add its link." }, 400);
    fileName = file.name.slice(0, 160); fileType = file.type;
    fileKey = `b2f/materials/${tid(c)}/${id}-${fileName.replace(/[^\w.\-]/g, "_")}`;
    await c.env.DOCUMENTS_R2.put(fileKey, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  } else if (!url || !/^https?:\/\//i.test(url)) return c.json({ error: "Upload a file or add a link starting with https://" }, 400);
  await db.insert(b2fMaterials).values({ id, tenantId: tid(c), courseId, title, kind, url, fileKey, fileName, fileType });
  return c.json({ id });
});
b2fAdminRoutes.get("/materials/:id/file", async (c) => {
  const [m] = await c.get("db").select().from(b2fMaterials).where(and(eq(b2fMaterials.id, c.req.param("id")), eq(b2fMaterials.tenantId, tid(c)))).limit(1);
  const obj = m?.fileKey ? await c.env.DOCUMENTS_R2.get(m.fileKey) : null;
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body as unknown as ReadableStream, { headers: { "Content-Type": m!.fileType ?? "application/octet-stream", "Cache-Control": "private, no-store" } });
});
b2fAdminRoutes.delete("/materials/:id", async (c) => {
  const db = c.get("db");
  const [m] = await db.select().from(b2fMaterials).where(and(eq(b2fMaterials.id, c.req.param("id")), eq(b2fMaterials.tenantId, tid(c)))).limit(1);
  if (m?.fileKey) await c.env.DOCUMENTS_R2.delete(m.fileKey).catch(() => {});
  await db.delete(b2fMaterials).where(and(eq(b2fMaterials.id, c.req.param("id")), eq(b2fMaterials.tenantId, tid(c))));
  return c.json({ ok: true });
});

// ── Enrolments (grant / remove access by hand) ──────────────────────────────

b2fAdminRoutes.post("/enrollments", async (c) => {
  const db = c.get("db");
  const b = await body(c);
  const f = await freelancer(c, clean(b.freelancerId, 60));
  const [course] = await db.select().from(b2fCourses).where(and(eq(b2fCourses.id, clean(b.courseId, 60)), eq(b2fCourses.tenantId, tid(c)))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const [e] = await db.select().from(b2fEnrollments).where(and(eq(b2fEnrollments.freelancerId, f.id), eq(b2fEnrollments.courseId, course.id))).limit(1);
  if (e) await db.update(b2fEnrollments).set({ status: "ACTIVE", activatedAt: e.activatedAt ?? new Date() }).where(eq(b2fEnrollments.id, e.id));
  else await db.insert(b2fEnrollments).values({ id: crypto.randomUUID(), tenantId: tid(c), freelancerId: f.id, courseId: course.id, status: "ACTIVE", completedClasses: [], activatedAt: new Date() });
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), f, { kind: "COURSE_ACCESS", link: `/app/courses/${course.id}`, onceKey: `b2f-access:${course.id}:${f.id}`,
    title: `Course access opened: ${course.title}`, body: "Your course is open. Classes, study materials and assignments are in My Courses." }));
  return c.json({ ok: true });
});
b2fAdminRoutes.patch("/enrollments/:id", async (c) => {
  const b = await body(c);
  const status = ["ACTIVE", "PENDING_PAYMENT", "REJECTED"].includes(String(b.status)) ? String(b.status) : null;
  if (!status) return c.json({ error: "Unknown status" }, 400);
  await c.get("db").update(b2fEnrollments).set({ status, ...(status === "ACTIVE" ? { activatedAt: new Date() } : {}) })
    .where(and(eq(b2fEnrollments.id, c.req.param("id")), eq(b2fEnrollments.tenantId, tid(c))));
  return c.json({ ok: true });
});

// ── Payment verification ────────────────────────────────────────────────────

b2fAdminRoutes.get("/payments", async (c) => {
  const db = c.get("db");
  const status = c.req.query("status");
  const q = clean(c.req.query("q"), 60);
  const conds: SQL[] = [eq(b2fPayments.tenantId, tid(c))];
  if (status) conds.push(eq(b2fPayments.status, status));
  if (q) conds.push(or(like(b2fPayments.transactionId, `%${q}%`), like(b2fFreelancers.name, `%${q}%`), like(b2fFreelancers.phone, `%${q}%`))!);
  const p = page(c);
  const [rows, total, counts] = await Promise.all([
    db.select({ p: b2fPayments, f: b2fFreelancers, course: b2fCourses.title, reviewer: users.name }).from(b2fPayments)
      .innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fPayments.freelancerId)).innerJoin(b2fCourses, eq(b2fCourses.id, b2fPayments.courseId))
      .leftJoin(users, eq(users.id, b2fPayments.reviewedBy)).where(and(...conds)).orderBy(desc(b2fPayments.createdAt)).limit(PAGE).offset((p - 1) * PAGE),
    db.select({ n: sql<number>`count(*)` }).from(b2fPayments).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fPayments.freelancerId)).where(and(...conds)),
    db.select({ status: b2fPayments.status, n: sql<number>`count(*)` }).from(b2fPayments).where(eq(b2fPayments.tenantId, tid(c))).groupBy(b2fPayments.status),
  ]);
  return c.json({
    payments: rows.map(({ p, f, course, reviewer }) => ({ ...p, amount: Number(p.amount), course, reviewer, hasScreenshot: !!p.screenshotKey,
      freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone } })),
    total: Number(total[0]?.n ?? 0), pageSize: PAGE, counts: Object.fromEntries(counts.map((r) => [r.status, Number(r.n)])),
  });
});
b2fAdminRoutes.get("/payments/:id/screenshot", async (c) => {
  const [p] = await c.get("db").select().from(b2fPayments).where(and(eq(b2fPayments.id, c.req.param("id")), eq(b2fPayments.tenantId, tid(c)))).limit(1);
  const obj = p?.screenshotKey ? await c.env.DOCUMENTS_R2.get(p.screenshotKey) : null;
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body as unknown as ReadableStream, { headers: { "Content-Type": p!.screenshotType ?? "image/jpeg", "Cache-Control": "private, no-store" } });
});

/** Approve → course access opens at once and the freelancer is told (bell, WhatsApp, email). Reject → back to "pay". */
b2fAdminRoutes.post("/payments/:id/:decision{approve|reject}", async (c) => {
  const db = c.get("db");
  const approve = c.req.param("decision") === "approve";
  const b = await body(c);
  const note = cleanMultiline(b.note, 500) || null;
  if (!approve && !note) return c.json({ error: "Write the reason so the freelancer knows what to fix." }, 400);
  const [row] = await db.select({ p: b2fPayments, f: b2fFreelancers, course: b2fCourses }).from(b2fPayments)
    .innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fPayments.freelancerId)).innerJoin(b2fCourses, eq(b2fCourses.id, b2fPayments.courseId))
    .where(and(eq(b2fPayments.id, c.req.param("id")), eq(b2fPayments.tenantId, tid(c)))).limit(1);
  if (!row) return c.json({ error: "Payment not found" }, 404);
  if (row.p.status !== "SUBMITTED") return c.json({ error: `This payment is already ${row.p.status.toLowerCase()}.` }, 409);
  const now = new Date();
  await db.update(b2fPayments).set({ status: approve ? "APPROVED" : "REJECTED", reviewNote: note, reviewedBy: staffId(c), reviewedAt: now }).where(eq(b2fPayments.id, row.p.id));
  await db.update(b2fEnrollments).set(approve ? { status: "ACTIVE", activatedAt: now } : { status: "PENDING_PAYMENT" }).where(eq(b2fEnrollments.id, row.p.enrollmentId));
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), row.f, approve
    ? { kind: "PAYMENT_APPROVED", link: `/app/courses/${row.course.id}`, onceKey: `b2f-pay-ok:${row.p.id}`,
        title: `Payment approved — ${row.course.title} is open`, body: `We verified your payment (transaction ${row.p.transactionId}). Your course, classes and study materials are now open in My Courses.` }
    : { kind: "PAYMENT_REJECTED", link: "/app/courses", onceKey: `b2f-pay-no:${row.p.id}`,
        title: "We could not verify your payment", body: `Transaction ${row.p.transactionId} for ${row.course.title}: ${note}\nPlease check and submit the payment again.` }));
  return c.json({ ok: true });
});

// ── Booking requests (ticketing desk) ───────────────────────────────────────

b2fAdminRoutes.get("/bookings", async (c) => {
  const db = c.get("db");
  const status = c.req.query("status");
  const q = clean(c.req.query("q"), 60);
  const conds: SQL[] = [eq(b2fBookingRequests.tenantId, tid(c))];
  if (status === "OPEN") conds.push(inArray(b2fBookingRequests.status, OPEN_REQUEST_STATUSES)); else if (status) conds.push(eq(b2fBookingRequests.status, status));
  if (q) {
    const m = /^br\s*(\d+)$/i.exec(q.replace(/[-\s]/g, ""));
    conds.push(m ? eq(b2fBookingRequests.requestNo, Number(m[1])) : or(like(b2fBookingRequests.customerName, `%${q}%`), like(b2fBookingRequests.customerPhone, `%${q}%`),
      like(b2fBookingRequests.pnr, `%${q}%`), like(b2fFreelancers.name, `%${q}%`))!);
  }
  const p = page(c);
  const [rows, total, counts] = await Promise.all([
    db.select({ r: b2fBookingRequests, f: b2fFreelancers }).from(b2fBookingRequests).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fBookingRequests.freelancerId))
      .where(and(...conds)).orderBy(desc(b2fBookingRequests.createdAt)).limit(PAGE).offset((p - 1) * PAGE),
    db.select({ n: sql<number>`count(*)` }).from(b2fBookingRequests).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fBookingRequests.freelancerId)).where(and(...conds)),
    db.select({ status: b2fBookingRequests.status, n: sql<number>`count(*)` }).from(b2fBookingRequests).where(eq(b2fBookingRequests.tenantId, tid(c))).groupBy(b2fBookingRequests.status),
  ]);
  return c.json({
    bookings: rows.map(({ r, f }) => ({ ...r, requestCode: requestCode(r.requestNo), statusLabel: requestStatusLabel(r.status), quotedFare: num(r.quotedFare),
      freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone, starLevel: f.starLevel } })),
    total: Number(total[0]?.n ?? 0), pageSize: PAGE, counts: Object.fromEntries(counts.map((r) => [r.status, Number(r.n)])), statuses: REQUEST_STATUSES,
  });
});
b2fAdminRoutes.get("/bookings/:id", async (c) => {
  const db = c.get("db");
  const [row] = await db.select({ r: b2fBookingRequests, f: b2fFreelancers }).from(b2fBookingRequests).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fBookingRequests.freelancerId))
    .where(and(eq(b2fBookingRequests.id, c.req.param("id")), eq(b2fBookingRequests.tenantId, tid(c)))).limit(1);
  if (!row) return c.json({ error: "Booking request not found" }, 404);
  const events = await db.select({ e: b2fBookingEvents, staff: users.name }).from(b2fBookingEvents).leftJoin(users, eq(users.id, b2fBookingEvents.actorId))
    .where(eq(b2fBookingEvents.requestId, row.r.id)).orderBy(asc(b2fBookingEvents.createdAt));
  const [payment, balance] = await Promise.all([requestPayment(db, row.r.id), walletBalance(db, row.f.id)]);
  return c.json({ booking: { ...row.r, requestCode: requestCode(row.r.requestNo), statusLabel: requestStatusLabel(row.r.status), quotedFare: num(row.r.quotedFare) },
    freelancer: freelancerOut(row.f), events: events.map(({ e, staff }) => ({ ...e, staff: e.actor === "STAFF" ? staff : null })),
    wallet: { balance, ...payment } });
});

/** Staff update: status, fare quote, PNR / ticket numbers, message. Every change is told to the freelancer. */
b2fAdminRoutes.patch("/bookings/:id", async (c) => {
  const db = c.get("db");
  const b = await body(c);
  const [row] = await db.select({ r: b2fBookingRequests, f: b2fFreelancers }).from(b2fBookingRequests).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fBookingRequests.freelancerId))
    .where(and(eq(b2fBookingRequests.id, c.req.param("id")), eq(b2fBookingRequests.tenantId, tid(c)))).limit(1);
  if (!row) return c.json({ error: "Booking request not found" }, 404);
  const r = row.r;
  const set: Partial<typeof b2fBookingRequests.$inferInsert> = { updatedAt: new Date(), handledBy: staffId(c) };
  // A fare paid from the freelancer's wallet is final: changing it would need a new payment.
  const fareChange = (b.quotedFare !== undefined && b.quotedFare !== null && b.quotedFare !== "" && Number(b.quotedFare) !== num(r.quotedFare))
    || ((b.status === "QUOTED" || b.status === "SUBMITTED" || b.status === "IN_PROGRESS") && b.status !== r.status);
  if (fareChange && (await requestPayment(db, r.id)).paid > 0)
    return c.json({ error: "This fare is already paid from the freelancer's wallet, so it can't be re-quoted. Cancel this request, refund it to the wallet and ask for a new request." }, 409);
  const parts: string[] = [];
  if (b.quotedFare !== undefined && b.quotedFare !== null && b.quotedFare !== "") {
    const fare = Number(b.quotedFare);
    if (!Number.isFinite(fare) || fare <= 0) return c.json({ error: "Enter the fare as a number." }, 400);
    set.quotedFare = String(fare); parts.push(`Fare: ${r.currency} ${fare.toLocaleString("en-IN")}`);
  }
  if (b.quoteNote !== undefined) { set.quoteNote = cleanMultiline(b.quoteNote, 1000) || null; if (set.quoteNote) parts.push(set.quoteNote); }
  if (b.airline !== undefined) set.airline = clean(b.airline, 60) || null;
  if (b.pnr !== undefined) { set.pnr = clean(b.pnr, 20).toUpperCase() || null; if (set.pnr) parts.push(`PNR: ${set.pnr}`); }
  if (b.ticketNumbers !== undefined) { set.ticketNumbers = clean(b.ticketNumbers, 300) || null; if (set.ticketNumbers) parts.push(`Ticket no.: ${set.ticketNumbers}`); }
  let to: string | null = null;
  if (b.status !== undefined && b.status !== r.status) {
    if (!(REQUEST_STATUS_KEYS as readonly string[]).includes(String(b.status))) return c.json({ error: "Unknown status" }, 400);
    to = String(b.status);
    set.status = to;
    if (to === "QUOTED") { if (!set.quotedFare && !r.quotedFare) return c.json({ error: "Enter the fare to quote." }, 400); set.quotedAt = new Date(); set.quoteReminderAt = null; }
    if (to === "TICKETED") { if (!(set.pnr ?? r.pnr)) return c.json({ error: "Enter the PNR before marking it ticketed." }, 400); set.ticketedAt = new Date(); }
  }
  const message = cleanMultiline(b.message, 1000);
  if (!to && !parts.length && !message && b.airline === undefined) return c.json({ error: "Nothing to update." }, 400);
  await db.update(b2fBookingRequests).set(set).where(eq(b2fBookingRequests.id, r.id));
  await addBookingEvent(db, { tenantId: tid(c), requestId: r.id, actor: "STAFF", actorId: staffId(c), fromStatus: to ? r.status : null, toStatus: to,
    text: [message, ...parts].filter(Boolean).join("\n") || null });
  // Keep the freelancer's customer record in step.
  if (to && r.customerId) {
    const map: Record<string, string> = { QUOTED: "QUOTED", TICKETED: "BOOKED", CANCELLED: "LOST", REJECTED: "LOST" };
    if (map[to]) await db.update(b2fCustomers).set({ bookingStatus: map[to], updatedAt: new Date() }).where(and(eq(b2fCustomers.id, r.customerId), eq(b2fCustomers.freelancerId, r.freelancerId)));
  }
  const code = requestCode(r.requestNo);
  const title = to === "QUOTED" ? `Fare quoted for ${r.customerName} — ${code}`
    : to === "TICKETED" ? `Ticket issued for ${r.customerName} — ${code}`
    : to ? `${code}: ${requestStatusLabel(to)}` : `Update on ${code}`;
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), row.f, {
    kind: "BOOKING_STATUS", link: `/app/bookings/${r.id}`, email: to === "TICKETED" || to === "QUOTED",
    title, body: [`${r.origin} → ${r.destination} · ${r.departDate}`, message, ...parts, to === "QUOTED" ? "Open the request to approve the fare." : ""].filter(Boolean).join("\n"),
  }));
  return c.json({ ok: true });
});

/** Refund a wallet-paid fare (once) after the request is cancelled or not possible. Up to the amount paid. */
b2fAdminRoutes.post("/bookings/:id/refund", async (c) => {
  const db = c.get("db");
  const b = await body(c);
  const [row] = await db.select({ r: b2fBookingRequests, f: b2fFreelancers }).from(b2fBookingRequests).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fBookingRequests.freelancerId))
    .where(and(eq(b2fBookingRequests.id, c.req.param("id")), eq(b2fBookingRequests.tenantId, tid(c)))).limit(1);
  if (!row) return c.json({ error: "Booking request not found" }, 404);
  const { r, f } = row;
  if (r.status !== "CANCELLED" && r.status !== "REJECTED") return c.json({ error: "Mark the request Cancelled or Not possible before refunding." }, 409);
  const pay = await requestPayment(db, r.id);
  if (!pay.paid) return c.json({ error: "Nothing was paid from the wallet for this request." }, 409);
  if (pay.refunded) return c.json({ error: "This request has already been refunded." }, 409);
  const amount = roundMoney(b.amount === undefined || b.amount === "" ? pay.paid : Number(b.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > pay.paid) return c.json({ error: `Enter a refund between ₹1 and ₹${pay.paid.toLocaleString("en-IN")}.` }, 400);
  const note = cleanMultiline(b.note, 300) || null;
  const res = await applyWalletTxn(db, { tenantId: tid(c), freelancerId: f.id, type: "REFUND", amount, requestId: r.id, createdBy: staffId(c),
    note: [`${requestCode(r.requestNo)} · ${r.customerName}`, note].filter(Boolean).join(" · ") });
  if (!res.ok) return c.json({ error: "This request has already been refunded." }, 409);
  const text = `₹${amount.toLocaleString("en-IN")} refunded to the wallet${amount < pay.paid ? ` (paid ₹${pay.paid.toLocaleString("en-IN")})` : ""}.${note ? `\n${note}` : ""}`;
  await addBookingEvent(db, { tenantId: tid(c), requestId: r.id, actor: "STAFF", actorId: staffId(c), text });
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), f, { kind: "WALLET", link: "/app/wallet", onceKey: `b2f-refund:${r.id}`,
    title: `Refund to your wallet — ${requestCode(r.requestNo)}`, body: `${r.origin} → ${r.destination} · ${r.customerName}\n${text}\nNew balance: ₹${res.balance.toLocaleString("en-IN")}` }));
  return c.json({ ok: true, balance: res.balance });
});

// ── Wallet (UPI top-ups, balances, adjustments) ─────────────────────────────

b2fAdminRoutes.get("/wallet/topups", async (c) => {
  const db = c.get("db");
  const status = c.req.query("status");
  const q = clean(c.req.query("q"), 60);
  const conds: SQL[] = [eq(b2fWalletTopups.tenantId, tid(c))];
  if (status) conds.push(eq(b2fWalletTopups.status, status));
  if (q) conds.push(or(like(b2fWalletTopups.transactionId, `%${q.toUpperCase()}%`), like(b2fFreelancers.name, `%${q}%`), like(b2fFreelancers.phone, `%${q}%`))!);
  const p = page(c);
  const [rows, total, counts] = await Promise.all([
    db.select({ t: b2fWalletTopups, f: b2fFreelancers, reviewer: users.name }).from(b2fWalletTopups)
      .innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fWalletTopups.freelancerId)).leftJoin(users, eq(users.id, b2fWalletTopups.reviewedBy))
      .where(and(...conds)).orderBy(desc(b2fWalletTopups.createdAt)).limit(PAGE).offset((p - 1) * PAGE),
    db.select({ n: sql<number>`count(*)` }).from(b2fWalletTopups).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fWalletTopups.freelancerId)).where(and(...conds)),
    db.select({ status: b2fWalletTopups.status, n: sql<number>`count(*)` }).from(b2fWalletTopups).where(eq(b2fWalletTopups.tenantId, tid(c))).groupBy(b2fWalletTopups.status),
  ]);
  return c.json({
    topups: rows.map(({ t, f, reviewer }) => ({ ...t, amount: Number(t.amount), reviewer, hasScreenshot: !!t.screenshotKey,
      freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone } })),
    total: Number(total[0]?.n ?? 0), pageSize: PAGE, counts: Object.fromEntries(counts.map((r) => [r.status, Number(r.n)])),
  });
});
b2fAdminRoutes.get("/wallet/topups/:id/screenshot", async (c) => {
  const [t] = await c.get("db").select().from(b2fWalletTopups).where(and(eq(b2fWalletTopups.id, c.req.param("id")), eq(b2fWalletTopups.tenantId, tid(c)))).limit(1);
  const obj = t?.screenshotKey ? await c.env.DOCUMENTS_R2.get(t.screenshotKey) : null;
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body as unknown as ReadableStream, { headers: { "Content-Type": t!.screenshotType ?? "image/jpeg", "Cache-Control": "private, no-store" } });
});

/** Approve → the wallet is credited once (the amount can be corrected to what reached the bank). Reject needs a reason. */
b2fAdminRoutes.post("/wallet/topups/:id/:decision{approve|reject}", async (c) => {
  const db = c.get("db");
  const approve = c.req.param("decision") === "approve";
  const b = await body(c);
  const note = cleanMultiline(b.note, 500) || null;
  if (!approve && !note) return c.json({ error: "Write the reason so the freelancer knows what to fix." }, 400);
  const [row] = await db.select({ t: b2fWalletTopups, f: b2fFreelancers }).from(b2fWalletTopups)
    .innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fWalletTopups.freelancerId))
    .where(and(eq(b2fWalletTopups.id, c.req.param("id")), eq(b2fWalletTopups.tenantId, tid(c)))).limit(1);
  if (!row) return c.json({ error: "Top-up not found" }, 404);
  const { t, f } = row;
  let amount = Number(t.amount);
  if (approve && b.amount !== undefined && b.amount !== "") {
    amount = roundMoney(Number(b.amount));
    if (!Number.isFinite(amount) || amount <= 0) return c.json({ error: "Enter the amount received as a number." }, 400);
  }
  // Only one decision wins.
  const [won] = await db.update(b2fWalletTopups).set({ status: approve ? "APPROVED" : "REJECTED", reviewNote: note, reviewedBy: staffId(c), reviewedAt: new Date(),
    ...(approve ? { amount: amount.toFixed(2) } : {}) })
    .where(and(eq(b2fWalletTopups.id, t.id), eq(b2fWalletTopups.status, "SUBMITTED"))).returning({ id: b2fWalletTopups.id });
  if (!won) return c.json({ error: `This top-up is already ${t.status.toLowerCase()}.` }, 409);
  let balance: number | null = null;
  if (approve) {
    const res = await applyWalletTxn(db, { tenantId: tid(c), freelancerId: f.id, type: "TOPUP", amount, topupId: t.id, createdBy: staffId(c), note: `UPI · UTR ${t.transactionId}` });
    balance = res.ok ? res.balance : await walletBalance(db, f.id);
  }
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), f, approve
    ? { kind: "WALLET", link: "/app/wallet", onceKey: `b2f-topup-ok:${t.id}`,
        title: `₹${amount.toLocaleString("en-IN")} added to your wallet`, body: `We verified your UPI top-up (UTR ${t.transactionId}).${amount !== Number(t.amount) ? ` Amount received: ₹${amount.toLocaleString("en-IN")} (you entered ₹${Number(t.amount).toLocaleString("en-IN")}).` : ""}${note ? `\n${note}` : ""}\nWallet balance: ₹${(balance ?? 0).toLocaleString("en-IN")}` }
    : { kind: "WALLET", link: "/app/wallet", onceKey: `b2f-topup-no:${t.id}`,
        title: "We could not verify your wallet top-up", body: `UTR ${t.transactionId} for ₹${Number(t.amount).toLocaleString("en-IN")}: ${note}\nPlease check and submit it again.` }));
  return c.json({ ok: true, balance });
});

/** Every freelancer with a wallet, highest balance first. */
b2fAdminRoutes.get("/wallet/balances", async (c) => {
  const q = clean(c.req.query("q"), 60);
  const conds: SQL[] = [eq(b2fWallets.tenantId, tid(c))];
  if (q) conds.push(or(like(b2fFreelancers.name, `%${q}%`), like(b2fFreelancers.phone, `%${q}%`))!);
  const rows = await c.get("db").select({ w: b2fWallets, f: b2fFreelancers }).from(b2fWallets).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fWallets.freelancerId))
    .where(and(...conds)).orderBy(desc(sql`cast(${b2fWallets.balance} as real)`)).limit(500);
  const total = rows.reduce((n, r) => n + Number(r.w.balance), 0);
  return c.json({ total: roundMoney(total), wallets: rows.map(({ w, f }) => ({ freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone },
    balance: Number(w.balance), updatedAt: w.updatedAt })) });
});

b2fAdminRoutes.get("/freelancers/:id/wallet", async (c) => {
  const f = await freelancer(c, c.req.param("id"));
  const db = c.get("db");
  const [balance, statement] = await Promise.all([walletBalance(db, f.id), walletStatement(db, f.id, 500)]);
  return c.json({ freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone }, balance, statement });
});

/** Staff correction: + credit or − debit (never below zero), with a reason the freelancer sees. */
b2fAdminRoutes.post("/freelancers/:id/wallet/adjust", async (c) => {
  const f = await freelancer(c, c.req.param("id"));
  const db = c.get("db");
  const b = await body(c);
  const amount = roundMoney(Number(b.amount));
  const note = cleanMultiline(b.note, 300);
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 500_000) return c.json({ error: "Enter the amount: positive to add, negative to deduct." }, 400);
  if (!note) return c.json({ error: "Write the reason; the freelancer sees it in their statement." }, 400);
  const res = await applyWalletTxn(db, { tenantId: tid(c), freelancerId: f.id, type: "ADJUSTMENT", amount, note, createdBy: staffId(c) });
  if (!res.ok) return c.json({ error: res.reason === "INSUFFICIENT" ? `The balance is only ₹${res.balance.toLocaleString("en-IN")}.` : "Try again." }, 409);
  c.executionCtx.waitUntil(notifyFreelancer(c.env, db, tid(c), f, { kind: "WALLET", link: "/app/wallet", onceKey: `b2f-adjust:${res.txnId}`,
    title: amount > 0 ? `₹${amount.toLocaleString("en-IN")} added to your wallet` : `₹${(-amount).toLocaleString("en-IN")} deducted from your wallet`,
    body: `${note}\nWallet balance: ₹${res.balance.toLocaleString("en-IN")}` }));
  return c.json({ ok: true, balance: res.balance });
});

// ── Customers (every freelancer's, read-only) ───────────────────────────────

b2fAdminRoutes.get("/customers", async (c) => {
  const db = c.get("db");
  const q = clean(c.req.query("q"), 60);
  const conds: SQL[] = [eq(b2fCustomers.tenantId, tid(c))];
  if (c.req.query("freelancerId")) conds.push(eq(b2fCustomers.freelancerId, String(c.req.query("freelancerId"))));
  if (c.req.query("bookingStatus")) conds.push(eq(b2fCustomers.bookingStatus, String(c.req.query("bookingStatus"))));
  if (q) conds.push(or(like(b2fCustomers.name, `%${q}%`), like(b2fCustomers.phone, `%${q}%`), like(b2fCustomers.email, `%${q}%`))!);
  const p = page(c);
  const [rows, total] = await Promise.all([
    db.select({ x: b2fCustomers, f: b2fFreelancers }).from(b2fCustomers).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fCustomers.freelancerId))
      .where(and(...conds)).orderBy(desc(b2fCustomers.updatedAt)).limit(PAGE).offset((p - 1) * PAGE),
    db.select({ n: sql<number>`count(*)` }).from(b2fCustomers).where(and(...conds)),
  ]);
  return c.json({ customers: rows.map(({ x, f }) => ({ ...x, freelancer: { id: f.id, code: freelancerCode(f.freelancerNo), name: f.name } })), total: Number(total[0]?.n ?? 0), pageSize: PAGE });
});

// ── Posters (daily fares + marketing) ───────────────────────────────────────

b2fAdminRoutes.get("/posters", async (c) => {
  const kind = c.req.query("kind");
  const conds: SQL[] = [eq(b2fPosters.tenantId, tid(c))];
  if (kind) conds.push(eq(b2fPosters.kind, kind));
  const rows = await c.get("db").select().from(b2fPosters).where(and(...conds)).orderBy(desc(b2fPosters.createdAt)).limit(300);
  return c.json({ posters: rows.map((p) => ({ ...p, fare: num(p.fare) })) });
});
/** Multipart: kind, title, caption, origin, destination, fare, travelDate, validUntil, image, notify. */
b2fAdminRoutes.post("/posters", async (c) => {
  const db = c.get("db");
  let form: FormData;
  try { form = await c.req.formData(); } catch { return c.json({ error: "Send the form" }, 400); }
  const kind = form.get("kind") === "MARKETING" ? "MARKETING" : "FARE";
  const title = clean(form.get("title"), 160);
  const image = form.get("image");
  if (!title) return c.json({ error: "Title is required" }, 400);
  if (!(image instanceof File) || !image.size) return c.json({ error: "Upload the poster image." }, 400);
  if (!["image/jpeg", "image/png", "image/webp"].includes(image.type)) return c.json({ error: "The poster must be a JPG, PNG or WEBP image." }, 400);
  if (image.size > MAX_POSTER) return c.json({ error: "The image is larger than 8 MB." }, 400);
  const id = crypto.randomUUID();
  const key = `b2f/posters/${tid(c)}/${id}.${image.type.split("/")[1]}`;
  await c.env.DOCUMENTS_R2.put(key, await image.arrayBuffer(), { httpMetadata: { contentType: image.type } });
  const d = (k: string) => { const v = clean(form.get(k), 10); return isDate(v) ? v : null; };
  const fare = Number(form.get("fare"));
  await db.insert(b2fPosters).values({ id, tenantId: tid(c), kind, title, caption: cleanMultiline(form.get("caption"), 1000) || null,
    origin: clean(form.get("origin"), 40).toUpperCase() || null, destination: clean(form.get("destination"), 40).toUpperCase() || null,
    fare: Number.isFinite(fare) && fare > 0 ? String(fare) : null, travelDate: d("travelDate"), validUntil: d("validUntil"), imageKey: key, imageType: image.type });
  if (form.get("notify") === "1") {
    const all = await db.select().from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tid(c)), eq(b2fFreelancers.status, "ACTIVE")));
    c.executionCtx.waitUntil(Promise.all(all.map((f) => notifyFreelancer(c.env, db, tid(c), f, {
      kind: kind === "FARE" ? "FARE_POSTER" : "MARKETING", link: kind === "FARE" ? "/app/posters" : "/app/posters?kind=MARKETING", email: false, whatsapp: true, onceKey: `b2f-poster:${id}:${f.id}`,
      title: kind === "FARE" ? `New fare poster: ${title}` : `New marketing poster: ${title}`, body: "Download it and share it with your customers.",
    }))));
  }
  return c.json({ id });
});
b2fAdminRoutes.patch("/posters/:id", async (c) => {
  const b = await body(c);
  const v: Partial<typeof b2fPosters.$inferInsert> = {};
  if (b.isActive !== undefined) v.isActive = !!b.isActive;
  if (b.title !== undefined) v.title = clean(b.title, 160) || "Poster";
  if (b.caption !== undefined) v.caption = cleanMultiline(b.caption, 1000) || null;
  if (b.validUntil !== undefined) v.validUntil = isDate(String(b.validUntil ?? "")) ? String(b.validUntil) : null;
  await c.get("db").update(b2fPosters).set(v).where(and(eq(b2fPosters.id, c.req.param("id")), eq(b2fPosters.tenantId, tid(c))));
  return c.json({ ok: true });
});
b2fAdminRoutes.delete("/posters/:id", async (c) => {
  const db = c.get("db");
  const [p] = await db.select().from(b2fPosters).where(and(eq(b2fPosters.id, c.req.param("id")), eq(b2fPosters.tenantId, tid(c)))).limit(1);
  if (p?.imageKey) await c.env.DOCUMENTS_R2.delete(p.imageKey).catch(() => {});
  await db.delete(b2fPosters).where(and(eq(b2fPosters.id, c.req.param("id")), eq(b2fPosters.tenantId, tid(c))));
  return c.json({ ok: true });
});

// ── Notifications (broadcast) ───────────────────────────────────────────────

/** To everyone active, a star level, a course's students, or one freelancer; website + optional WhatsApp / email. */
b2fAdminRoutes.post("/notifications", async (c) => {
  const db = c.get("db");
  const b = await body(c);
  const title = clean(b.title, 160);
  const text = cleanMultiline(b.body, 2000);
  if (!title || !text) return c.json({ error: "Write the title and the message." }, 400);
  const target = String(b.target ?? "ALL");
  const conds: SQL[] = [eq(b2fFreelancers.tenantId, tid(c)), eq(b2fFreelancers.status, "ACTIVE")];
  if (target === "LEVEL") conds.push(eq(b2fFreelancers.starLevel, clean(b.level, 20)));
  if (target === "ONE") conds.push(eq(b2fFreelancers.id, clean(b.freelancerId, 60)));
  let rows = await db.select().from(b2fFreelancers).where(and(...conds));
  if (target === "COURSE") {
    const ids = new Set((await db.select({ f: b2fEnrollments.freelancerId }).from(b2fEnrollments)
      .where(and(eq(b2fEnrollments.courseId, clean(b.courseId, 60)), eq(b2fEnrollments.status, "ACTIVE")))).map((r) => r.f));
    rows = rows.filter((f) => ids.has(f.id));
  }
  if (!rows.length) return c.json({ error: "No active freelancer matches." }, 400);
  const batch = crypto.randomUUID();
  const link = clean(b.link, 200) || undefined;
  c.executionCtx.waitUntil(Promise.all(rows.map((f) => notifyFreelancer(c.env, db, tid(c), f, {
    kind: "ANNOUNCEMENT", title, body: text, link: link && link.startsWith("/") ? link : undefined,
    whatsapp: b.whatsapp === true, email: b.email === true, onceKey: `b2f-note:${batch}:${f.id}`,
  }))));
  return c.json({ ok: true, recipients: rows.length });
});
b2fAdminRoutes.get("/notifications", async (c) => {
  const rows = await c.get("db").select({ title: b2fNotifications.title, body: b2fNotifications.body, kind: b2fNotifications.kind, sentAt: sql<string>`min(${b2fNotifications.createdAt})`,
    recipients: sql<number>`count(*)`, read: sql<number>`sum(case when ${b2fNotifications.readAt} is null then 0 else 1 end)` })
    .from(b2fNotifications).where(and(eq(b2fNotifications.tenantId, tid(c)), eq(b2fNotifications.kind, "ANNOUNCEMENT")))
    .groupBy(b2fNotifications.title, b2fNotifications.body, b2fNotifications.kind, sql`substr(${b2fNotifications.createdAt}, 1, 16)`)
    .orderBy(desc(sql`min(${b2fNotifications.createdAt})`)).limit(50);
  return c.json({ sent: rows.map((r) => ({ ...r, recipients: Number(r.recipients), read: Number(r.read) })) });
});

// ── Reports & analytics ─────────────────────────────────────────────────────

/** Performance per freelancer (from / to: YYYY-MM-DD on request dates). ?format=csv for a download. */
b2fAdminRoutes.get("/reports/performance", async (c) => {
  const db = c.get("db");
  const from = isDate(c.req.query("from") ?? "") ? c.req.query("from")! : "0000-01-01";
  const to = isDate(c.req.query("to") ?? "") ? c.req.query("to")! : "9999-12-31";
  const toEnd = `${to}T23:59:59.999Z`;
  const [freelancers, reqs, customers, enrol, paid] = await Promise.all([
    db.select().from(b2fFreelancers).where(eq(b2fFreelancers.tenantId, tid(c))),
    db.select({ f: b2fBookingRequests.freelancerId, status: b2fBookingRequests.status, n: sql<number>`count(*)`, value: sql<number>`coalesce(sum(${b2fBookingRequests.quotedFare}), 0)` })
      .from(b2fBookingRequests).where(and(eq(b2fBookingRequests.tenantId, tid(c)), gte(b2fBookingRequests.createdAt, new Date(`${from}T00:00:00Z`)), sql`${b2fBookingRequests.createdAt} <= ${toEnd}`))
      .groupBy(b2fBookingRequests.freelancerId, b2fBookingRequests.status),
    db.select({ f: b2fCustomers.freelancerId, n: sql<number>`count(*)` }).from(b2fCustomers).where(eq(b2fCustomers.tenantId, tid(c))).groupBy(b2fCustomers.freelancerId),
    db.select({ f: b2fEnrollments.freelancerId, active: sql<number>`sum(case when ${b2fEnrollments.status} = 'ACTIVE' then 1 else 0 end)`, done: sql<number>`sum(case when ${b2fEnrollments.completedAt} is not null then 1 else 0 end)` })
      .from(b2fEnrollments).where(eq(b2fEnrollments.tenantId, tid(c))).groupBy(b2fEnrollments.freelancerId),
    db.select({ f: b2fPayments.freelancerId, total: sql<number>`coalesce(sum(${b2fPayments.amount}), 0)` }).from(b2fPayments)
      .where(and(eq(b2fPayments.tenantId, tid(c)), eq(b2fPayments.status, "APPROVED"))).groupBy(b2fPayments.freelancerId),
  ]);
  const rows = freelancers.map((f) => {
    const mine = reqs.filter((r) => r.f === f.id);
    const count = (s: string) => Number(mine.find((r) => r.status === s)?.n ?? 0);
    const total = mine.reduce((a, r) => a + Number(r.n), 0);
    const ticketed = count("TICKETED");
    const scores = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
    const e = enrol.find((x) => x.f === f.id);
    return {
      id: f.id, code: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone, city: f.city, status: f.status, starLevel: f.starLevel, starLabel: starLabel(f.starLevel),
      overall: overallScore(scores), scores, requests: total, ticketed, cancelled: count("CANCELLED") + count("REJECTED"), open: OPEN_REQUEST_STATUSES.reduce((a, s) => a + count(s), 0),
      conversion: total ? Math.round((ticketed / total) * 100) : 0,
      ticketedValue: Number(mine.find((r) => r.status === "TICKETED")?.value ?? 0),
      customers: Number(customers.find((x) => x.f === f.id)?.n ?? 0), coursesActive: Number(e?.active ?? 0), coursesCompleted: Number(e?.done ?? 0),
      feesPaid: Number(paid.find((x) => x.f === f.id)?.total ?? 0), joinedAt: f.createdAt, lastLoginAt: f.lastLoginAt,
    };
  }).sort((a, b) => b.ticketed - a.ticketed || b.overall - a.overall);
  if (c.req.query("format") === "csv") {
    const header = ["Freelancer ID", "Name", "Mobile", "City", "Status", "Ranking", "Overall score", ...SCORE_KEYS.map((k) => SCORE_LABEL[k]),
      "Requests", "Ticketed", "Cancelled/rejected", "Open", "Conversion %", "Ticketed value (INR)", "Customers", "Active courses", "Completed courses", "Fees paid (INR)", "Joined"];
    const body = csv([header, ...rows.map((r) => [r.code, r.name, r.phone, r.city, r.status, r.starLabel, r.overall, ...SCORE_KEYS.map((k) => r.scores[k]),
      r.requests, r.ticketed, r.cancelled, r.open, r.conversion, r.ticketedValue, r.customers, r.coursesActive, r.coursesCompleted, r.feesPaid, new Date(r.joinedAt).toISOString().slice(0, 10)])]);
    return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="b2f-performance-${from}-${to}.csv"` } });
  }
  const totals = rows.reduce((a, r) => ({ requests: a.requests + r.requests, ticketed: a.ticketed + r.ticketed, value: a.value + r.ticketedValue, fees: a.fees + r.feesPaid }), { requests: 0, ticketed: 0, value: 0, fees: 0 });
  return c.json({ rows, totals, from, to });
});

/** Registrations, payments and requests by month (last 12 months). */
b2fAdminRoutes.get("/reports/trend", async (c) => {
  const db = c.get("db");
  const since = new Date(); since.setUTCMonth(since.getUTCMonth() - 11, 1); since.setUTCHours(0, 0, 0, 0);
  const month = (col: unknown) => sql<string>`substr(${col}, 1, 7)`;
  const [reg, pay, reqs] = await Promise.all([
    db.select({ m: month(b2fFreelancers.createdAt), n: sql<number>`count(*)` }).from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tid(c)), gte(b2fFreelancers.createdAt, since))).groupBy(month(b2fFreelancers.createdAt)),
    db.select({ m: month(b2fPayments.reviewedAt), n: sql<number>`count(*)`, total: sql<number>`coalesce(sum(${b2fPayments.amount}), 0)` }).from(b2fPayments)
      .where(and(eq(b2fPayments.tenantId, tid(c)), eq(b2fPayments.status, "APPROVED"), gte(b2fPayments.reviewedAt, since))).groupBy(month(b2fPayments.reviewedAt)),
    db.select({ m: month(b2fBookingRequests.createdAt), n: sql<number>`count(*)`, ticketed: sql<number>`sum(case when ${b2fBookingRequests.status} = 'TICKETED' then 1 else 0 end)` })
      .from(b2fBookingRequests).where(and(eq(b2fBookingRequests.tenantId, tid(c)), gte(b2fBookingRequests.createdAt, since))).groupBy(month(b2fBookingRequests.createdAt)),
  ]);
  const months: string[] = [];
  for (let i = 0; i < 12; i++) { const d = new Date(since); d.setUTCMonth(since.getUTCMonth() + i); months.push(d.toISOString().slice(0, 7)); }
  return c.json({ months: months.map((m) => ({
    month: m, registrations: Number(reg.find((r) => r.m === m)?.n ?? 0), paymentsApproved: Number(pay.find((r) => r.m === m)?.n ?? 0),
    fees: Number(pay.find((r) => r.m === m)?.total ?? 0), requests: Number(reqs.find((r) => r.m === m)?.n ?? 0), ticketed: Number(reqs.find((r) => r.m === m)?.ticketed ?? 0),
  })) });
});

// ── Enquiries (Contact Us) ──────────────────────────────────────────────────

b2fAdminRoutes.get("/enquiries", async (c) => {
  const status = c.req.query("status");
  const conds: SQL[] = [eq(b2fEnquiries.tenantId, tid(c))];
  if (status) conds.push(eq(b2fEnquiries.status, status));
  const rows = await c.get("db").select().from(b2fEnquiries).where(and(...conds)).orderBy(desc(b2fEnquiries.createdAt)).limit(200);
  return c.json({ enquiries: rows });
});
b2fAdminRoutes.patch("/enquiries/:id", async (c) => {
  const b = await body(c);
  const status = ["NEW", "CONTACTED", "CLOSED"].includes(String(b.status)) ? String(b.status) : null;
  if (!status) return c.json({ error: "Unknown status" }, 400);
  await c.get("db").update(b2fEnquiries).set({ status }).where(and(eq(b2fEnquiries.id, c.req.param("id")), eq(b2fEnquiries.tenantId, tid(c))));
  return c.json({ ok: true });
});

// ── Website settings ────────────────────────────────────────────────────────

b2fAdminRoutes.get("/settings", async (c) => c.json({ settings: await getB2fSettings(c.env, tid(c)), levels: STAR_LEVELS }));
b2fAdminRoutes.put("/settings", async (c) => {
  const role = c.get("userRole");
  if (role !== "SUPER_ADMIN" && role !== "TENANT_ADMIN") return c.json({ error: "Only an admin can change the B2F website settings." }, 403);
  const b = await body(c);
  const cur = await getB2fSettings(c.env, tid(c));
  const s: B2fSettings = { ...DEFAULT_SETTINGS, ...cur };
  const text = (k: keyof B2fSettings, max: number, multi = false) => { if (b[k] !== undefined) (s as unknown as Record<string, unknown>)[k] = multi ? cleanMultiline(b[k], max) : clean(b[k], max); };
  text("siteName", 80); text("tagline", 200); text("about", 4000, true); text("whatsapp", 20); text("phone", 30); text("email", 120); text("address", 300, true);
  text("staffEmail", 120); text("paymentInstructions", 2000, true); text("upiId", 80); text("bookingPortalUrl", 200); text("directCriteria", 1000, true);
  if (b.staffPhones !== undefined) s.staffPhones = (Array.isArray(b.staffPhones) ? b.staffPhones : String(b.staffPhones ?? "").split(/[\n,]/))
    .map((p) => normalizePhone(String(p))).filter((p): p is string => !!p).slice(0, 10);
  if (b.requireApproval !== undefined) s.requireApproval = !!b.requireApproval;
  if (b.weeklyReport !== undefined) s.weeklyReport = !!b.weeklyReport;
  if (b.walletPayQuotes !== undefined) s.walletPayQuotes = !!b.walletPayQuotes;
  if (b.directMinLevel !== undefined && (STAR_KEYS as readonly string[]).includes(String(b.directMinLevel))) s.directMinLevel = String(b.directMinLevel) as StarLevel;
  if (s.bookingPortalUrl && !/^https:\/\//.test(s.bookingPortalUrl)) return c.json({ error: "The booking portal address must start with https://" }, 400);
  await saveB2fSettings(c.env, tid(c), s);
  return c.json({ settings: s });
});
