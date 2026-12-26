// ZAMRA B2F — public website and freelancer dashboard API (docs/b2f.md).
//   /api/b2f/public/*  site settings, courses, mentors, posters' images, Contact Us (no sign-in)
//   /api/b2f/auth/*    register (automatic unique freelancer ID), sign in, forgot / reset password
//   /api/b2f/*         the signed-in freelancer: profile, dashboard, courses, payments, materials,
//                      posters, customers, booking requests (mode 1), direct access (mode 2), ranking, bell
import { Hono, type Context } from "hono";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql, like } from "drizzle-orm";
import {
  b2fAssignments, b2fBookingEvents, b2fBookingRequests, b2fClasses, b2fCourses, b2fCustomers, b2fEnquiries, b2fEnrollments,
  b2fFreelancers, b2fMaterials, b2fMentors, b2fNotifications, b2fPayments, b2fPosters, b2fRankHistory, b2fSubmissions, b2fWalletTopups,
  type B2fPassenger,
} from "@zamrabooking/db/schema";
import type { Env } from "../types.js";
import { normalizePhone, phoneVariants } from "../lib/customer-otp.js";
import { pbkdf2HashPassword, verifyPassword } from "./auth.js";
import { sendCustomerWhatsApp } from "../lib/customer-notify.js";
import { emailLayout, sendMail } from "../lib/email.js";
import { B2F_WALLET_CURRENCY, TOPUP_MAX, TOPUP_MIN, applyWalletTxn, requestPayment, roundMoney, walletBalance, walletStatement } from "../lib/b2f-wallet.js";
import {
  CUSTOMER_BOOKING_STATUSES, EMPTY_SCORES, FOLLOW_UP_STATUSES, MAX_SCREENSHOT, OPEN_REQUEST_STATUSES, SCORE_KEYS, SCORE_LABEL,
  STAR_LEVELS, UPLOAD_TYPES, addBookingEvent, alertStaff, b2fAuth, clean, cleanMultiline, freelancerCode, getB2fSettings, isEmail,
  levelIndex, nextFreelancerNo, nextRequestNo, normalizeScores, notifyFreelancer, overallScore, publicSettings, requestCode,
  requestStatusLabel, signB2fToken, starLabel, withNextNo, type B2fVariables,
} from "../lib/b2f.js";

type E = { Bindings: Env; Variables: B2fVariables };
type Ctx = Context<E>;
export const b2fRoutes = new Hono<E>();

const ip = (c: Ctx) => c.req.header("cf-connecting-ip") ?? "unknown";
async function overLimit(c: Ctx, name: string, limit: number) {
  const key = `b2f_rl:${name}:${c.get("tenantId")}:${ip(c)}:${new Date().toISOString().slice(0, 13)}`;
  const used = Number(await c.env.SESSIONS_KV.get(key).catch(() => null) ?? 0);
  if (used >= limit) return true;
  await c.env.SESSIONS_KV.put(key, String(used + 1), { expirationTtl: 3700 }).catch(() => {});
  return false;
}

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const iata = (v: unknown) => clean(v, 40).toUpperCase();
async function body(c: Ctx): Promise<Record<string, unknown>> {
  try { return await c.req.json(); } catch { return {}; }
}

type Freelancer = typeof b2fFreelancers.$inferSelect;
function profileOf(f: Freelancer) {
  const scores = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
  return {
    id: f.id, freelancerId: freelancerCode(f.freelancerNo), name: f.name, phone: f.phone, email: f.email, city: f.city, state: f.state,
    experience: f.experience, status: f.status, starLevel: f.starLevel, starLabel: starLabel(f.starLevel), scores, overall: overallScore(scores),
    bookingMode: f.bookingMode, mentorId: f.mentorId, joinedAt: f.createdAt,
  };
}

function cleanPassengers(v: unknown): B2fPassenger[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 9).map((p) => {
    const o = (p ?? {}) as Record<string, unknown>;
    const type = ["ADT", "CHD", "INF"].includes(String(o.type)) ? (o.type as B2fPassenger["type"]) : "ADT";
    return { type, title: clean(o.title, 10) || undefined, firstName: clean(o.firstName, 60), lastName: clean(o.lastName, 60),
      dob: isDate(clean(o.dob, 10)) ? clean(o.dob, 10) : undefined, passport: clean(o.passport, 20).toUpperCase() || undefined };
  }).filter((p) => p.firstName || p.lastName);
}

// ═════════════════════════════════════════════════════════════════════════════
// Public
// ═════════════════════════════════════════════════════════════════════════════

const coursePublic = (c: typeof b2fCourses.$inferSelect) => ({
  id: c.id, slug: c.slug, title: c.title, summary: c.summary, description: c.description, level: c.level, duration: c.duration,
  price: Number(c.price), currency: c.currency, highlights: c.highlights ?? [], mentorId: c.mentorId,
});

b2fRoutes.get("/public/site", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const [settings, courses, mentors, counts] = await Promise.all([
    getB2fSettings(c.env, tenantId),
    db.select().from(b2fCourses).where(and(eq(b2fCourses.tenantId, tenantId), eq(b2fCourses.isPublished, true))).orderBy(asc(b2fCourses.sortOrder), asc(b2fCourses.createdAt)),
    db.select({ id: b2fMentors.id, name: b2fMentors.name, expertise: b2fMentors.expertise, bio: b2fMentors.bio }).from(b2fMentors)
      .where(and(eq(b2fMentors.tenantId, tenantId), eq(b2fMentors.isActive, true))).orderBy(asc(b2fMentors.name)),
    db.select({ n: sql<number>`count(*)` }).from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tenantId), eq(b2fFreelancers.status, "ACTIVE"))),
  ]);
  return c.json({ settings: publicSettings(settings), courses: courses.map(coursePublic), mentors, freelancers: Number(counts[0]?.n ?? 0), starLevels: STAR_LEVELS },
    200, { "Cache-Control": "public, max-age=60" });
});

b2fRoutes.get("/public/courses/:slug", async (c) => {
  const db = c.get("db");
  const [course] = await db.select().from(b2fCourses).where(and(eq(b2fCourses.tenantId, c.get("tenantId")), eq(b2fCourses.slug, c.req.param("slug")), eq(b2fCourses.isPublished, true))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const classes = await db.select({ id: b2fClasses.id, title: b2fClasses.title, kind: b2fClasses.kind, scheduledAt: b2fClasses.scheduledAt, durationMin: b2fClasses.durationMin })
    .from(b2fClasses).where(eq(b2fClasses.courseId, course.id)).orderBy(asc(b2fClasses.sortOrder), asc(b2fClasses.scheduledAt));
  const [mentor] = course.mentorId ? await db.select({ name: b2fMentors.name, expertise: b2fMentors.expertise, bio: b2fMentors.bio }).from(b2fMentors).where(eq(b2fMentors.id, course.mentorId)).limit(1) : [];
  return c.json({ course: coursePublic(course), classes, mentor: mentor ?? null });
});

// Poster images are public: freelancers share them with their customers.
b2fRoutes.get("/public/posters/:id/image", async (c) => {
  const [p] = await c.get("db").select({ key: b2fPosters.imageKey, type: b2fPosters.imageType }).from(b2fPosters)
    .where(and(eq(b2fPosters.id, c.req.param("id")), eq(b2fPosters.tenantId, c.get("tenantId")))).limit(1);
  if (!p?.key) return c.json({ error: "Not found" }, 404);
  const obj = await c.env.DOCUMENTS_R2.get(p.key);
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body as unknown as ReadableStream, { headers: { "Content-Type": p.type ?? "image/jpeg", "Cache-Control": "public, max-age=86400" } });
});

b2fRoutes.post("/public/contact", async (c) => {
  if (await overLimit(c, "contact", 10)) return c.json({ error: "Too many messages from this connection. Please try again later." }, 429);
  const b = await body(c);
  const name = clean(b.name, 80);
  const phone = b.phone ? normalizePhone(String(b.phone)) : null;
  const email = clean(b.email, 120);
  const message = cleanMultiline(b.message, 2000);
  if (!name) return c.json({ error: "Please enter your name." }, 400);
  if (!phone && !isEmail(email)) return c.json({ error: "Please enter your mobile number or email." }, 400);
  const id = crypto.randomUUID();
  const db = c.get("db");
  await db.insert(b2fEnquiries).values({ id, tenantId: c.get("tenantId"), name, phone, email: isEmail(email) ? email : null, message });
  c.executionCtx.waitUntil(alertStaff(c.env, db, c.get("tenantId"), "New enquiry", [`Name: ${name}`, `Mobile: ${phone ?? "-"}`, `Email: ${email || "-"}`, message.slice(0, 500)], `b2f-enquiry:${id}`));
  return c.json({ ok: true });
});

// ═════════════════════════════════════════════════════════════════════════════
// Registration and sign-in
// ═════════════════════════════════════════════════════════════════════════════

b2fRoutes.post("/auth/register", async (c) => {
  if (await overLimit(c, "register", 10)) return c.json({ error: "Too many registrations from this connection. Please try again in an hour." }, 429);
  const b = await body(c);
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const name = clean(b.name, 80);
  const phone = normalizePhone(String(b.phone ?? ""));
  const email = clean(b.email, 120).toLowerCase();
  const password = String(b.password ?? "");
  if (name.length < 2) return c.json({ error: "Please enter your full name." }, 400);
  if (!phone) return c.json({ error: "Please enter a valid mobile (WhatsApp) number." }, 400);
  if (email && !isEmail(email)) return c.json({ error: "Please enter a valid email address." }, 400);
  if (password.length < 8) return c.json({ error: "Choose a password of at least 8 characters." }, 400);

  const [exists] = await db.select({ id: b2fFreelancers.id }).from(b2fFreelancers)
    .where(and(eq(b2fFreelancers.tenantId, tenantId), or(eq(b2fFreelancers.phone, phone), email ? eq(b2fFreelancers.email, email) : sql`0`))).limit(1);
  if (exists) return c.json({ error: "An account with this mobile number or email already exists. Please sign in." }, 409);

  const settings = await getB2fSettings(c.env, tenantId);
  const id = crypto.randomUUID();
  const passwordHash = await pbkdf2HashPassword(password);
  const status = settings.requireApproval ? "PENDING" : "ACTIVE";
  const no = await withNextNo(() => nextFreelancerNo(db, tenantId), async (freelancerNo) => {
    await db.insert(b2fFreelancers).values({
      id, tenantId, freelancerNo, name, phone, email: email || null, passwordHash, status,
      city: clean(b.city, 60) || null, state: clean(b.state, 60) || null, experience: clean(b.experience, 200) || null, scores: EMPTY_SCORES,
    });
    return freelancerNo;
  });
  const code = freelancerCode(no);
  const f = { id, name, phone, email: email || null };
  c.executionCtx.waitUntil(Promise.all([
    notifyFreelancer(c.env, db, tenantId, f, {
      kind: "WELCOME", link: "/app", onceKey: `b2f-welcome:${id}`,
      title: `Welcome to ZAMRA B2F — your ID is ${code}`,
      body: status === "ACTIVE"
        ? `Your freelancer account is ready. Freelancer ID: ${code}. Sign in to choose your course, get daily fare posters and send booking requests.`
        : `We received your registration. Freelancer ID: ${code}. Our team will review it and let you know once your account is approved.`,
    }),
    alertStaff(c.env, db, tenantId, "New freelancer registration", [`${code} · ${name}`, `Mobile: ${phone}`, `Email: ${email || "-"}`, `City: ${clean(b.city, 60) || "-"}`,
      status === "PENDING" ? "Waiting for approval (Admin → ZAMRA B2F → Freelancers)." : "Account is active."], `b2f-reg:${id}`),
  ]));
  if (status !== "ACTIVE") return c.json({ ok: true, freelancerId: code, pending: true });
  const token = await signB2fToken(c.env, tenantId, id);
  return c.json({ ok: true, freelancerId: code, token });
});

/** Sign in with mobile number, email or freelancer ID + password. */
b2fRoutes.post("/auth/login", async (c) => {
  if (await overLimit(c, "login", 30)) return c.json({ error: "Too many attempts. Please try again later." }, 429);
  const b = await body(c);
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const login = clean(b.login, 120);
  const password = String(b.password ?? "");
  if (!login || !password) return c.json({ error: "Enter your mobile number, email or freelancer ID and your password." }, 400);
  const idMatch = /^zb2f\s*(\d+)$/i.exec(login.replace(/[-\s]/g, ""));
  const phone = normalizePhone(login);
  const where = idMatch ? eq(b2fFreelancers.freelancerNo, Number(idMatch[1]))
    : phone ? inArray(b2fFreelancers.phone, phoneVariants(phone))
    : eq(b2fFreelancers.email, login.toLowerCase());
  const [f] = await db.select().from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tenantId), where)).limit(1);
  if (!f || !(await verifyPassword(password, f.passwordHash))) return c.json({ error: "The sign-in details are not correct." }, 401);
  if (f.status === "PENDING") return c.json({ error: "Your registration is waiting for approval. We will message you on WhatsApp once it is approved." }, 403);
  if (f.status !== "ACTIVE") return c.json({ error: "Your account is not active. Please contact ZAMRA B2F." }, 403);
  await db.update(b2fFreelancers).set({ lastLoginAt: new Date() }).where(eq(b2fFreelancers.id, f.id));
  return c.json({ token: await signB2fToken(c.env, tenantId, f.id), profile: profileOf(f) });
});

const RESET_TTL = 900;
b2fRoutes.post("/auth/forgot", async (c) => {
  if (await overLimit(c, "forgot", 8)) return c.json({ error: "Too many attempts. Please try again later." }, 429);
  const b = await body(c);
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const login = clean(b.login, 120);
  const phone = normalizePhone(login);
  const [f] = await db.select().from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tenantId),
    phone ? inArray(b2fFreelancers.phone, phoneVariants(phone)) : eq(b2fFreelancers.email, login.toLowerCase()))).limit(1);
  if (f && f.status === "ACTIVE") {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
    await c.env.SESSIONS_KV.put(`b2f_reset:${f.id}`, JSON.stringify({ code, tries: 0 }), { expirationTtl: RESET_TTL });
    const text = `${code} is your ZAMRA B2F password reset code. Valid for 15 minutes. Do not share it with anyone.`;
    c.executionCtx.waitUntil(Promise.all([
      sendCustomerWhatsApp(c.env, db, tenantId, { phone: f.phone, text, category: "otp" }).catch(() => null),
      f.email ? sendMail(c.env, db, tenantId, { to: f.email, subject: "Your ZAMRA B2F password reset code", category: "auth",
        html: emailLayout({ title: "Reset your password", body: `<p>Your code is <b style="font-size:20px;letter-spacing:3px">${code}</b></p><p>It is valid for 15 minutes.</p>` }) }).catch(() => null) : null,
    ]));
  }
  // Same answer either way (no account discovery).
  return c.json({ ok: true, message: "If an account exists, a reset code has been sent by WhatsApp and email." });
});

b2fRoutes.post("/auth/reset", async (c) => {
  if (await overLimit(c, "reset", 20)) return c.json({ error: "Too many attempts. Please try again later." }, 429);
  const b = await body(c);
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const login = clean(b.login, 120);
  const phone = normalizePhone(login);
  const password = String(b.password ?? "");
  if (password.length < 8) return c.json({ error: "Choose a password of at least 8 characters." }, 400);
  const [f] = await db.select().from(b2fFreelancers).where(and(eq(b2fFreelancers.tenantId, tenantId),
    phone ? inArray(b2fFreelancers.phone, phoneVariants(phone)) : eq(b2fFreelancers.email, login.toLowerCase()))).limit(1);
  const key = f ? `b2f_reset:${f.id}` : "";
  const saved = f ? await c.env.SESSIONS_KV.get(key, "json") as { code: string; tries: number } | null : null;
  if (!f || !saved) return c.json({ error: "The code has expired. Please request a new one." }, 400);
  if (saved.code !== clean(b.code, 6)) {
    if (saved.tries >= 4) await c.env.SESSIONS_KV.delete(key);
    else await c.env.SESSIONS_KV.put(key, JSON.stringify({ ...saved, tries: saved.tries + 1 }), { expirationTtl: RESET_TTL });
    return c.json({ error: "The code is not correct." }, 400);
  }
  await c.env.SESSIONS_KV.delete(key);
  await db.update(b2fFreelancers).set({ passwordHash: await pbkdf2HashPassword(password), updatedAt: new Date() }).where(eq(b2fFreelancers.id, f.id));
  return c.json({ ok: true });
});

// ═════════════════════════════════════════════════════════════════════════════
// Signed-in freelancer
// ═════════════════════════════════════════════════════════════════════════════

const PRIVATE = /^\/api\/b2f\/(?!public\/|auth\/)/;
b2fRoutes.use("*", (c, next) => (PRIVATE.test(c.req.path) ? b2fAuth(c, next) : next()));

async function me(c: Ctx) {
  const [f] = await c.get("db").select().from(b2fFreelancers).where(eq(b2fFreelancers.id, c.get("freelancerId"))).limit(1);
  return f!;
}

b2fRoutes.get("/me", async (c) => {
  const f = await me(c);
  const [mentor] = f.mentorId ? await c.get("db").select({ name: b2fMentors.name, phone: b2fMentors.phone, email: b2fMentors.email, expertise: b2fMentors.expertise })
    .from(b2fMentors).where(eq(b2fMentors.id, f.mentorId)).limit(1) : [];
  const [unread] = await c.get("db").select({ n: sql<number>`count(*)` }).from(b2fNotifications).where(and(eq(b2fNotifications.freelancerId, f.id), isNull(b2fNotifications.readAt)));
  return c.json({ profile: profileOf(f), mentor: mentor ?? null, unread: Number(unread?.n ?? 0) });
});

b2fRoutes.patch("/me", async (c) => {
  const b = await body(c);
  const set: Partial<Freelancer> = { updatedAt: new Date() };
  if (b.name !== undefined) { const v = clean(b.name, 80); if (v.length < 2) return c.json({ error: "Please enter your full name." }, 400); set.name = v; }
  if (b.email !== undefined) {
    const v = clean(b.email, 120).toLowerCase();
    if (v && !isEmail(v)) return c.json({ error: "Please enter a valid email address." }, 400);
    if (v) {
      const [taken] = await c.get("db").select({ id: b2fFreelancers.id }).from(b2fFreelancers)
        .where(and(eq(b2fFreelancers.tenantId, c.get("tenantId")), eq(b2fFreelancers.email, v), sql`${b2fFreelancers.id} <> ${c.get("freelancerId")}`)).limit(1);
      if (taken) return c.json({ error: "This email is used by another account." }, 409);
    }
    set.email = v || null;
  }
  for (const k of ["city", "state", "experience"] as const) if (b[k] !== undefined) set[k] = clean(b[k], k === "experience" ? 200 : 60) || null;
  await c.get("db").update(b2fFreelancers).set(set).where(eq(b2fFreelancers.id, c.get("freelancerId")));
  return c.json({ profile: profileOf(await me(c)) });
});

b2fRoutes.post("/me/password", async (c) => {
  const b = await body(c);
  const f = await me(c);
  if (!(await verifyPassword(String(b.current ?? ""), f.passwordHash))) return c.json({ error: "Your current password is not correct." }, 400);
  const next = String(b.password ?? "");
  if (next.length < 8) return c.json({ error: "Choose a password of at least 8 characters." }, 400);
  await c.get("db").update(b2fFreelancers).set({ passwordHash: await pbkdf2HashPassword(next), updatedAt: new Date() }).where(eq(b2fFreelancers.id, f.id));
  return c.json({ ok: true });
});

b2fRoutes.get("/dashboard", async (c) => {
  const db = c.get("db");
  const fid = c.get("freelancerId");
  const tenantId = c.get("tenantId");
  const today = new Date().toISOString().slice(0, 10);
  const [f, enrollments, reqs, customers, followToday, notes, posters] = await Promise.all([
    me(c),
    db.select({ e: b2fEnrollments, title: b2fCourses.title }).from(b2fEnrollments).innerJoin(b2fCourses, eq(b2fCourses.id, b2fEnrollments.courseId)).where(eq(b2fEnrollments.freelancerId, fid)),
    db.select({ status: b2fBookingRequests.status, n: sql<number>`count(*)` }).from(b2fBookingRequests).where(eq(b2fBookingRequests.freelancerId, fid)).groupBy(b2fBookingRequests.status),
    db.select({ n: sql<number>`count(*)` }).from(b2fCustomers).where(eq(b2fCustomers.freelancerId, fid)),
    db.select({ n: sql<number>`count(*)` }).from(b2fCustomers).where(and(eq(b2fCustomers.freelancerId, fid), sql`${b2fCustomers.followUpAt} <= ${today}`, inArray(b2fCustomers.followUpStatus, ["PENDING", "CONTACTED", "INTERESTED"]))),
    db.select().from(b2fNotifications).where(eq(b2fNotifications.freelancerId, fid)).orderBy(desc(b2fNotifications.createdAt)).limit(5),
    db.select({ id: b2fPosters.id, title: b2fPosters.title, kind: b2fPosters.kind }).from(b2fPosters)
      .where(and(eq(b2fPosters.tenantId, tenantId), eq(b2fPosters.isActive, true), eq(b2fPosters.kind, "FARE"), or(isNull(b2fPosters.validUntil), gte(b2fPosters.validUntil, today))))
      .orderBy(desc(b2fPosters.createdAt)).limit(4),
  ]);
  const active = enrollments.filter((r) => r.e.status === "ACTIVE").map((r) => r.e.courseId);
  const upcoming = active.length ? await db.select({ id: b2fClasses.id, courseId: b2fClasses.courseId, title: b2fClasses.title, scheduledAt: b2fClasses.scheduledAt, meetingUrl: b2fClasses.meetingUrl, durationMin: b2fClasses.durationMin })
    .from(b2fClasses).where(and(inArray(b2fClasses.courseId, active), gte(b2fClasses.scheduledAt, new Date(Date.now() - 2 * 3_600_000)))).orderBy(asc(b2fClasses.scheduledAt)).limit(5) : [];
  const by = Object.fromEntries(reqs.map((r) => [r.status, Number(r.n)]));
  return c.json({
    profile: profileOf(f),
    stats: {
      courses: enrollments.map((r) => ({ courseId: r.e.courseId, title: r.title, status: r.e.status })),
      openRequests: OPEN_REQUEST_STATUSES.reduce((a, s) => a + (by[s] ?? 0), 0),
      quoted: by.QUOTED ?? 0, ticketed: by.TICKETED ?? 0,
      customers: Number(customers[0]?.n ?? 0), followUpsDue: Number(followToday[0]?.n ?? 0),
    },
    upcoming, notifications: notes, posters,
  });
});

// ── Courses, enrolment, payment ─────────────────────────────────────────────

b2fRoutes.get("/courses", async (c) => {
  const db = c.get("db");
  const [courses, mine, payments] = await Promise.all([
    db.select().from(b2fCourses).where(and(eq(b2fCourses.tenantId, c.get("tenantId")), eq(b2fCourses.isPublished, true))).orderBy(asc(b2fCourses.sortOrder), asc(b2fCourses.createdAt)),
    db.select().from(b2fEnrollments).where(eq(b2fEnrollments.freelancerId, c.get("freelancerId"))),
    db.select().from(b2fPayments).where(eq(b2fPayments.freelancerId, c.get("freelancerId"))).orderBy(desc(b2fPayments.createdAt)),
  ]);
  const settings = await getB2fSettings(c.env, c.get("tenantId"));
  // Courses the freelancer enrolled in stay visible even if unpublished later.
  const extraIds = mine.map((e) => e.courseId).filter((id) => !courses.some((x) => x.id === id));
  const extra = extraIds.length ? await db.select().from(b2fCourses).where(inArray(b2fCourses.id, extraIds)) : [];
  return c.json({
    courses: [...courses, ...extra].map((x) => {
      const e = mine.find((m) => m.courseId === x.id);
      const last = payments.find((p) => p.courseId === x.id);
      return { ...coursePublic(x), enrollment: e ? { id: e.id, status: e.status, completed: e.completedClasses?.length ?? 0, completedAt: e.completedAt } : null,
        lastPayment: last ? { status: last.status, transactionId: last.transactionId, reviewNote: last.reviewNote, createdAt: last.createdAt } : null };
    }),
    payment: { instructions: settings.paymentInstructions, upiId: settings.upiId },
  });
});

b2fRoutes.post("/courses/:id/enroll", async (c) => {
  const db = c.get("db");
  const fid = c.get("freelancerId");
  const [course] = await db.select().from(b2fCourses).where(and(eq(b2fCourses.id, c.req.param("id")), eq(b2fCourses.tenantId, c.get("tenantId")), eq(b2fCourses.isPublished, true))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const [existing] = await db.select().from(b2fEnrollments).where(and(eq(b2fEnrollments.freelancerId, fid), eq(b2fEnrollments.courseId, course.id))).limit(1);
  if (existing) {
    if (existing.status === "REJECTED") await db.update(b2fEnrollments).set({ status: "PENDING_PAYMENT" }).where(eq(b2fEnrollments.id, existing.id));
    return c.json({ enrollmentId: existing.id, status: existing.status === "REJECTED" ? "PENDING_PAYMENT" : existing.status });
  }
  const free = Number(course.price) <= 0;
  const id = crypto.randomUUID();
  await db.insert(b2fEnrollments).values({ id, tenantId: c.get("tenantId"), freelancerId: fid, courseId: course.id, status: free ? "ACTIVE" : "PENDING_PAYMENT",
    completedClasses: [], activatedAt: free ? new Date() : null });
  return c.json({ enrollmentId: id, status: free ? "ACTIVE" : "PENDING_PAYMENT" });
});

/** Manual payment: transaction ID + screenshot (multipart). Staff verify in Admin → Payment verification. */
b2fRoutes.post("/payments", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const fid = c.get("freelancerId");
  let form: FormData;
  try { form = await c.req.formData(); } catch { return c.json({ error: "Send the payment form with the screenshot." }, 400); }
  const enrollmentId = clean(form.get("enrollmentId"), 60);
  const transactionId = clean(form.get("transactionId"), 60).replace(/\s/g, "");
  const method = clean(form.get("method"), 20).toUpperCase() || "UPI";
  const file = form.get("screenshot");
  if (transactionId.length < 4) return c.json({ error: "Please enter the transaction ID / UTR number." }, 400);
  if (!(file instanceof File) || !file.size) return c.json({ error: "Please upload the payment screenshot." }, 400);
  if (!UPLOAD_TYPES.includes(file.type)) return c.json({ error: "The screenshot must be a JPG, PNG, WEBP image or a PDF." }, 400);
  if (file.size > MAX_SCREENSHOT) return c.json({ error: "The screenshot is larger than 5 MB." }, 400);

  const [row] = await db.select({ e: b2fEnrollments, course: b2fCourses }).from(b2fEnrollments).innerJoin(b2fCourses, eq(b2fCourses.id, b2fEnrollments.courseId))
    .where(and(eq(b2fEnrollments.id, enrollmentId), eq(b2fEnrollments.freelancerId, fid))).limit(1);
  if (!row) return c.json({ error: "Enrol in the course first." }, 404);
  if (row.e.status === "ACTIVE") return c.json({ error: "This course is already open for you." }, 409);
  if (row.e.status === "PAYMENT_SUBMITTED") return c.json({ error: "Your payment is already waiting for verification." }, 409);
  const [dupe] = await db.select({ id: b2fPayments.id }).from(b2fPayments).where(and(eq(b2fPayments.tenantId, tenantId), eq(b2fPayments.transactionId, transactionId))).limit(1);
  if (dupe) return c.json({ error: "This transaction ID has already been submitted." }, 409);

  const id = crypto.randomUUID();
  const ext = file.type === "application/pdf" ? "pdf" : file.type.split("/")[1];
  const key = `b2f/payments/${tenantId}/${id}.${ext}`;
  await c.env.DOCUMENTS_R2.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  await db.insert(b2fPayments).values({ id, tenantId, freelancerId: fid, enrollmentId, courseId: row.course.id, amount: row.course.price, currency: row.course.currency,
    method, transactionId, screenshotKey: key, screenshotType: file.type, status: "SUBMITTED" });
  await db.update(b2fEnrollments).set({ status: "PAYMENT_SUBMITTED" }).where(eq(b2fEnrollments.id, enrollmentId));
  const f = await me(c);
  c.executionCtx.waitUntil(alertStaff(c.env, db, tenantId, "Payment to verify", [`${freelancerCode(f.freelancerNo)} · ${f.name} (${f.phone})`,
    `Course: ${row.course.title}`, `Amount: ${row.course.currency} ${Number(row.course.price)}`, `Transaction ID: ${transactionId} (${method})`], `b2f-pay:${id}`));
  return c.json({ ok: true, paymentId: id });
});

b2fRoutes.get("/payments", async (c) => {
  const rows = await c.get("db").select({ p: b2fPayments, course: b2fCourses.title }).from(b2fPayments).innerJoin(b2fCourses, eq(b2fCourses.id, b2fPayments.courseId))
    .where(eq(b2fPayments.freelancerId, c.get("freelancerId"))).orderBy(desc(b2fPayments.createdAt));
  return c.json({ payments: rows.map(({ p, course }) => ({ id: p.id, course, amount: Number(p.amount), currency: p.currency, method: p.method, transactionId: p.transactionId,
    status: p.status, reviewNote: p.reviewNote, createdAt: p.createdAt, reviewedAt: p.reviewedAt })) });
});

async function activeEnrollment(c: Ctx, courseId: string) {
  const [e] = await c.get("db").select().from(b2fEnrollments).where(and(eq(b2fEnrollments.freelancerId, c.get("freelancerId")), eq(b2fEnrollments.courseId, courseId), eq(b2fEnrollments.status, "ACTIVE"))).limit(1);
  return e ?? null;
}

/** A course the freelancer has access to: classes, materials and assignments. */
b2fRoutes.get("/my-courses/:id", async (c) => {
  const db = c.get("db");
  const courseId = c.req.param("id");
  const [course] = await db.select().from(b2fCourses).where(and(eq(b2fCourses.id, courseId), eq(b2fCourses.tenantId, c.get("tenantId")))).limit(1);
  if (!course) return c.json({ error: "Course not found" }, 404);
  const e = await activeEnrollment(c, courseId);
  if (!e) return c.json({ error: "This course opens after your payment is verified.", locked: true }, 403);
  const [classes, materials, assignments, subs] = await Promise.all([
    db.select().from(b2fClasses).where(eq(b2fClasses.courseId, courseId)).orderBy(asc(b2fClasses.sortOrder), asc(b2fClasses.scheduledAt)),
    db.select().from(b2fMaterials).where(eq(b2fMaterials.courseId, courseId)).orderBy(desc(b2fMaterials.createdAt)),
    db.select().from(b2fAssignments).where(eq(b2fAssignments.courseId, courseId)).orderBy(asc(b2fAssignments.dueAt)),
    db.select().from(b2fSubmissions).where(eq(b2fSubmissions.freelancerId, c.get("freelancerId"))),
  ]);
  const done = new Set(e.completedClasses ?? []);
  return c.json({
    course: coursePublic(course), completedAt: e.completedAt,
    classes: classes.map(({ reminderDayAt: _a, reminderHourAt: _b, tenantId: _t, ...k }) => ({ ...k, completed: done.has(k.id) })),
    materials: materials.map(materialOut),
    assignments: assignments.map((a) => {
      const s = subs.find((x) => x.assignmentId === a.id);
      return { id: a.id, title: a.title, instructions: a.instructions, dueAt: a.dueAt, maxScore: a.maxScore,
        submission: s ? { answer: s.answer, link: s.link, status: s.status, score: s.score, feedback: s.feedback, submittedAt: s.submittedAt } : null };
    }),
  });
});

b2fRoutes.post("/classes/:id/complete", async (c) => {
  const db = c.get("db");
  const [k] = await db.select().from(b2fClasses).where(and(eq(b2fClasses.id, c.req.param("id")), eq(b2fClasses.tenantId, c.get("tenantId")))).limit(1);
  if (!k) return c.json({ error: "Class not found" }, 404);
  const e = await activeEnrollment(c, k.courseId);
  if (!e) return c.json({ error: "Course not open" }, 403);
  const b = await body(c);
  const done = new Set(e.completedClasses ?? []);
  if (b.completed === false) done.delete(k.id); else done.add(k.id);
  const all = await db.select({ id: b2fClasses.id }).from(b2fClasses).where(eq(b2fClasses.courseId, k.courseId));
  const finished = all.length > 0 && all.every((x) => done.has(x.id));
  await db.update(b2fEnrollments).set({ completedClasses: [...done], completedAt: finished ? (e.completedAt ?? new Date()) : null }).where(eq(b2fEnrollments.id, e.id));
  return c.json({ ok: true, completed: done.size, total: all.length, courseCompleted: finished });
});

b2fRoutes.post("/assignments/:id/submit", async (c) => {
  const db = c.get("db");
  const [a] = await db.select().from(b2fAssignments).where(and(eq(b2fAssignments.id, c.req.param("id")), eq(b2fAssignments.tenantId, c.get("tenantId")))).limit(1);
  if (!a) return c.json({ error: "Assignment not found" }, 404);
  if (!(await activeEnrollment(c, a.courseId))) return c.json({ error: "Course not open" }, 403);
  const b = await body(c);
  const answer = cleanMultiline(b.answer, 10_000);
  const link = clean(b.link, 500);
  if (!answer && !link) return c.json({ error: "Write your answer or add a link." }, 400);
  if (link && !/^https?:\/\//i.test(link)) return c.json({ error: "The link must start with https://" }, 400);
  const fid = c.get("freelancerId");
  const [s] = await db.select().from(b2fSubmissions).where(and(eq(b2fSubmissions.assignmentId, a.id), eq(b2fSubmissions.freelancerId, fid))).limit(1);
  if (s?.status === "REVIEWED") return c.json({ error: "This assignment has already been reviewed." }, 409);
  if (s) await db.update(b2fSubmissions).set({ answer, link: link || null, submittedAt: new Date() }).where(eq(b2fSubmissions.id, s.id));
  else await db.insert(b2fSubmissions).values({ id: crypto.randomUUID(), tenantId: c.get("tenantId"), assignmentId: a.id, freelancerId: fid, answer, link: link || null });
  return c.json({ ok: true });
});

// ── Study materials ─────────────────────────────────────────────────────────

function materialOut(m: typeof b2fMaterials.$inferSelect) {
  return { id: m.id, courseId: m.courseId, title: m.title, kind: m.kind, url: m.url, fileName: m.fileName, hasFile: !!m.fileKey, createdAt: m.createdAt };
}

b2fRoutes.get("/materials", async (c) => {
  const db = c.get("db");
  const active = (await db.select({ id: b2fEnrollments.courseId }).from(b2fEnrollments)
    .where(and(eq(b2fEnrollments.freelancerId, c.get("freelancerId")), eq(b2fEnrollments.status, "ACTIVE")))).map((r) => r.id);
  const rows = await db.select({ m: b2fMaterials, course: b2fCourses.title }).from(b2fMaterials).leftJoin(b2fCourses, eq(b2fCourses.id, b2fMaterials.courseId))
    .where(and(eq(b2fMaterials.tenantId, c.get("tenantId")), active.length ? or(isNull(b2fMaterials.courseId), inArray(b2fMaterials.courseId, active)) : isNull(b2fMaterials.courseId)))
    .orderBy(desc(b2fMaterials.createdAt));
  return c.json({ materials: rows.map(({ m, course }) => ({ ...materialOut(m), course })) });
});

b2fRoutes.get("/materials/:id/file", async (c) => {
  const db = c.get("db");
  const [m] = await db.select().from(b2fMaterials).where(and(eq(b2fMaterials.id, c.req.param("id")), eq(b2fMaterials.tenantId, c.get("tenantId")))).limit(1);
  if (!m?.fileKey) return c.json({ error: "Not found" }, 404);
  if (m.courseId && !(await activeEnrollment(c, m.courseId))) return c.json({ error: "Course not open" }, 403);
  const obj = await c.env.DOCUMENTS_R2.get(m.fileKey);
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body as unknown as ReadableStream, { headers: {
    "Content-Type": m.fileType ?? "application/octet-stream", "Cache-Control": "private, no-store",
    "Content-Disposition": `inline; filename="${(m.fileName ?? "material").replace(/[^\w.\- ]/g, "_")}"`,
  } });
});

// ── Posters ─────────────────────────────────────────────────────────────────

b2fRoutes.get("/posters", async (c) => {
  const kind = c.req.query("kind") === "MARKETING" ? "MARKETING" : "FARE";
  const today = new Date().toISOString().slice(0, 10);
  const rows = await c.get("db").select().from(b2fPosters).where(and(eq(b2fPosters.tenantId, c.get("tenantId")), eq(b2fPosters.kind, kind), eq(b2fPosters.isActive, true),
    or(isNull(b2fPosters.validUntil), gte(b2fPosters.validUntil, today)))).orderBy(desc(b2fPosters.createdAt)).limit(200);
  return c.json({ posters: rows.map((p) => ({ id: p.id, kind: p.kind, title: p.title, caption: p.caption, origin: p.origin, destination: p.destination,
    fare: num(p.fare), travelDate: p.travelDate, validUntil: p.validUntil, hasImage: !!p.imageKey, createdAt: p.createdAt })) });
});

// ── Customers ───────────────────────────────────────────────────────────────

function customerInput(b: Record<string, unknown>) {
  const out: Partial<typeof b2fCustomers.$inferInsert> = {};
  if (b.name !== undefined) out.name = clean(b.name, 80);
  if (b.phone !== undefined) out.phone = clean(b.phone, 20) || null;
  if (b.email !== undefined) out.email = clean(b.email, 120).toLowerCase() || null;
  if (b.origin !== undefined) out.origin = iata(b.origin) || null;
  if (b.destination !== undefined) out.destination = iata(b.destination) || null;
  if (b.travelDate !== undefined) out.travelDate = isDate(clean(b.travelDate, 10)) ? clean(b.travelDate, 10) : null;
  if (b.followUpAt !== undefined) out.followUpAt = isDate(clean(b.followUpAt, 10)) ? clean(b.followUpAt, 10) : null;
  if (b.passengers !== undefined) out.passengers = cleanPassengers(b.passengers);
  if (b.bookingStatus !== undefined && (CUSTOMER_BOOKING_STATUSES as readonly string[]).includes(String(b.bookingStatus))) out.bookingStatus = String(b.bookingStatus);
  if (b.followUpStatus !== undefined && (FOLLOW_UP_STATUSES as readonly string[]).includes(String(b.followUpStatus))) out.followUpStatus = String(b.followUpStatus);
  if (b.notes !== undefined) out.notes = cleanMultiline(b.notes, 2000) || null;
  return out;
}

b2fRoutes.get("/customers", async (c) => {
  const q = clean(c.req.query("q"), 60);
  const followup = c.req.query("followup");
  const today = new Date().toISOString().slice(0, 10);
  const conds = [eq(b2fCustomers.freelancerId, c.get("freelancerId"))];
  if (q) conds.push(or(like(b2fCustomers.name, `%${q}%`), like(b2fCustomers.phone, `%${q}%`), like(b2fCustomers.email, `%${q}%`))!);
  if (followup === "today") conds.push(sql`${b2fCustomers.followUpAt} <= ${today}`, inArray(b2fCustomers.followUpStatus, ["PENDING", "CONTACTED", "INTERESTED"]));
  const rows = await c.get("db").select().from(b2fCustomers).where(and(...conds)).orderBy(desc(b2fCustomers.updatedAt)).limit(500);
  return c.json({ customers: rows });
});

b2fRoutes.post("/customers", async (c) => {
  const v = customerInput(await body(c));
  if (!v.name) return c.json({ error: "Please enter the customer's name." }, 400);
  const id = crypto.randomUUID();
  await c.get("db").insert(b2fCustomers).values({ ...v, name: v.name, id, tenantId: c.get("tenantId"), freelancerId: c.get("freelancerId") });
  const [row] = await c.get("db").select().from(b2fCustomers).where(eq(b2fCustomers.id, id));
  return c.json({ customer: row });
});

b2fRoutes.patch("/customers/:id", async (c) => {
  const v = customerInput(await body(c));
  if (v.name !== undefined && !v.name) return c.json({ error: "Please enter the customer's name." }, 400);
  const where = and(eq(b2fCustomers.id, c.req.param("id")), eq(b2fCustomers.freelancerId, c.get("freelancerId")));
  const [row] = await c.get("db").update(b2fCustomers).set({ ...v, updatedAt: new Date() }).where(where).returning();
  if (!row) return c.json({ error: "Customer not found" }, 404);
  return c.json({ customer: row });
});

b2fRoutes.delete("/customers/:id", async (c) => {
  await c.get("db").delete(b2fCustomers).where(and(eq(b2fCustomers.id, c.req.param("id")), eq(b2fCustomers.freelancerId, c.get("freelancerId"))));
  return c.json({ ok: true });
});

// ── Booking requests (mode 1: central ZAMRA booking) ────────────────────────

function requestOut(r: typeof b2fBookingRequests.$inferSelect) {
  return { ...r, requestCode: requestCode(r.requestNo), statusLabel: requestStatusLabel(r.status), quotedFare: num(r.quotedFare) };
}

b2fRoutes.get("/bookings", async (c) => {
  const view = c.req.query("view");   // "open" (requests) | "history"
  const conds = [eq(b2fBookingRequests.freelancerId, c.get("freelancerId"))];
  if (view === "open") conds.push(inArray(b2fBookingRequests.status, OPEN_REQUEST_STATUSES));
  if (view === "history") conds.push(inArray(b2fBookingRequests.status, ["TICKETED", "CANCELLED", "REJECTED"]));
  const rows = await c.get("db").select().from(b2fBookingRequests).where(and(...conds)).orderBy(desc(b2fBookingRequests.createdAt)).limit(500);
  return c.json({ bookings: rows.map(requestOut) });
});

b2fRoutes.get("/bookings/:id", async (c) => {
  const db = c.get("db");
  const [r] = await db.select().from(b2fBookingRequests).where(and(eq(b2fBookingRequests.id, c.req.param("id")), eq(b2fBookingRequests.freelancerId, c.get("freelancerId")))).limit(1);
  if (!r) return c.json({ error: "Booking request not found" }, 404);
  const events = await db.select().from(b2fBookingEvents).where(eq(b2fBookingEvents.requestId, r.id)).orderBy(asc(b2fBookingEvents.createdAt));
  const settings = await getB2fSettings(c.env, c.get("tenantId"));
  const [payment, balance] = await Promise.all([requestPayment(db, r.id), walletBalance(db, r.freelancerId)]);
  return c.json({ booking: requestOut(r), events: events.map(({ actorId: _a, tenantId: _t, ...e }) => e),
    wallet: { payQuotes: walletPays(settings, r), balance, ...payment } });
});

b2fRoutes.post("/bookings", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const fid = c.get("freelancerId");
  const b = await body(c);
  const origin = iata(b.origin);
  const destination = iata(b.destination);
  const departDate = clean(b.departDate, 10);
  const tripType = ["ONE_WAY", "ROUND_TRIP", "MULTI_CITY"].includes(String(b.tripType)) ? String(b.tripType) : "ONE_WAY";
  const returnDate = clean(b.returnDate, 10);
  const customerName = clean(b.customerName, 80);
  const adults = Math.max(1, Math.min(9, Number(b.adults ?? 1) | 0));
  const children = Math.max(0, Math.min(8, Number(b.children ?? 0) | 0));
  const infants = Math.max(0, Math.min(adults, Number(b.infants ?? 0) | 0));
  if (!customerName) return c.json({ error: "Please enter the customer's name." }, 400);
  if (!origin || !destination) return c.json({ error: "Please enter From and To." }, 400);
  if (!isDate(departDate) || departDate < new Date().toISOString().slice(0, 10)) return c.json({ error: "Please choose a travel date from today onwards." }, 400);
  if (tripType === "ROUND_TRIP" && (!isDate(returnDate) || returnDate < departDate)) return c.json({ error: "Please choose a return date after the travel date." }, 400);

  let customerId = clean(b.customerId, 60) || null;
  if (customerId) {
    const [own] = await db.select({ id: b2fCustomers.id }).from(b2fCustomers).where(and(eq(b2fCustomers.id, customerId), eq(b2fCustomers.freelancerId, fid))).limit(1);
    if (!own) customerId = null;
  }
  const passengers = cleanPassengers(b.passengers);
  const customerPhone = clean(b.customerPhone, 20) || null;
  const customerEmail = clean(b.customerEmail, 120).toLowerCase() || null;
  // Save the customer in Customer Management too, unless already there.
  if (!customerId && b.saveCustomer !== false) {
    customerId = crypto.randomUUID();
    await db.insert(b2fCustomers).values({ id: customerId, tenantId, freelancerId: fid, name: customerName, phone: customerPhone, email: customerEmail,
      origin, destination, travelDate: departDate, passengers, bookingStatus: "ENQUIRY", followUpStatus: "PENDING" });
  }
  const id = crypto.randomUUID();
  const no = await withNextNo(() => nextRequestNo(db, tenantId), async (requestNo) => {
    await db.insert(b2fBookingRequests).values({
      id, tenantId, requestNo, freelancerId: fid, customerId, customerName, customerPhone, customerEmail, tripType, origin, destination, departDate,
      returnDate: tripType === "ROUND_TRIP" ? returnDate : null, adults, children, infants,
      cabin: ["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"].includes(String(b.cabin)) ? String(b.cabin) : "ECONOMY",
      preferredAirline: clean(b.preferredAirline, 60) || null, passengers, notes: cleanMultiline(b.notes, 2000) || null, status: "SUBMITTED",
    });
    return requestNo;
  });
  await addBookingEvent(db, { tenantId, requestId: id, actor: "FREELANCER", actorId: fid, toStatus: "SUBMITTED", text: "Booking request sent to the ZAMRA ticketing desk." });
  const f = await me(c);
  c.executionCtx.waitUntil(alertStaff(c.env, db, tenantId, `Booking request ${requestCode(no)}`, [
    `From ${freelancerCode(f.freelancerNo)} · ${f.name} (${f.phone})`, `Customer: ${customerName}${customerPhone ? ` · ${customerPhone}` : ""}`,
    `${origin} → ${destination} · ${departDate}${tripType === "ROUND_TRIP" ? ` ↩ ${returnDate}` : ""}`, `Passengers: ${adults} adult(s), ${children} child(ren), ${infants} infant(s)`,
  ], `b2f-br:${id}`));
  return c.json({ id, requestCode: requestCode(no) });
});

/** The freelancer answers a quote (approve / cancel) or writes to the desk. */
b2fRoutes.post("/bookings/:id/action", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const fid = c.get("freelancerId");
  const [r] = await db.select().from(b2fBookingRequests).where(and(eq(b2fBookingRequests.id, c.req.param("id")), eq(b2fBookingRequests.freelancerId, fid))).limit(1);
  if (!r) return c.json({ error: "Booking request not found" }, 404);
  const b = await body(c);
  const action = String(b.action ?? "");
  const message = cleanMultiline(b.message, 1000);
  let to: string | null = null;
  let paidText = "";
  if (action === "approve") {
    if (r.status !== "QUOTED") return c.json({ error: "There is no fare quote to approve." }, 409);
    to = "APPROVED";
    // Only one approval wins: QUOTED → APPROVED is a conditional update.
    const [won] = await db.update(b2fBookingRequests).set({ status: to, updatedAt: new Date() })
      .where(and(eq(b2fBookingRequests.id, r.id), eq(b2fBookingRequests.status, "QUOTED"))).returning({ id: b2fBookingRequests.id });
    if (!won) return c.json({ error: "There is no fare quote to approve." }, 409);
    if (walletPays(await getB2fSettings(c.env, tenantId), r)) {
      const fare = roundMoney(Number(r.quotedFare));
      const paid = await applyWalletTxn(db, { tenantId, freelancerId: fid, type: "BOOKING", amount: -fare, requestId: r.id,
        note: `${requestCode(r.requestNo)} · ${r.customerName} · ${r.origin} → ${r.destination}` });
      if (!paid.ok && paid.reason === "INSUFFICIENT") {
        await db.update(b2fBookingRequests).set({ status: "QUOTED", updatedAt: new Date() })
          .where(and(eq(b2fBookingRequests.id, r.id), eq(b2fBookingRequests.status, "APPROVED")));
        const short = roundMoney(fare - paid.balance);
        return c.json({ error: `Your wallet balance is ₹${paid.balance.toLocaleString("en-IN")}. Top up ₹${short.toLocaleString("en-IN")} more to approve this fare.`,
          code: "WALLET_LOW", balance: paid.balance, shortfall: short }, 402);
      }
      paidText = ` ₹${fare.toLocaleString("en-IN")} paid from the wallet.`;
    }
  }
  else if (action === "cancel") {
    if (!OPEN_REQUEST_STATUSES.includes(r.status as never)) return c.json({ error: "This request can no longer be cancelled here. Please message the desk." }, 409);
    const pay = await requestPayment(db, r.id);
    if (pay.paid > 0 && !pay.refunded) return c.json({ error: "This fare is already paid from your wallet. Please message the desk to cancel; the refund goes back to your wallet." }, 409);
    to = "CANCELLED";
    await db.update(b2fBookingRequests).set({ status: to, updatedAt: new Date() }).where(eq(b2fBookingRequests.id, r.id));
  }
  else if (action !== "message" || !message) return c.json({ error: "Write a message." }, 400);
  await addBookingEvent(db, { tenantId, requestId: r.id, actor: "FREELANCER", actorId: fid, fromStatus: to ? r.status : null, toStatus: to,
    text: [message, to === "APPROVED" ? `Fare approved — please issue the ticket.${paidText}` : to === "CANCELLED" && !message ? "Request cancelled by the freelancer." : ""].filter(Boolean).join("\n") || null });
  if (to) {
    await db.update(b2fCustomers).set({ bookingStatus: to === "APPROVED" ? "QUOTED" : "LOST", updatedAt: new Date() })
      .where(and(eq(b2fCustomers.id, r.customerId ?? ""), eq(b2fCustomers.freelancerId, fid)));
  }
  const f = await me(c);
  c.executionCtx.waitUntil(alertStaff(c.env, db, tenantId, `${requestCode(r.requestNo)}: ${to ? requestStatusLabel(to) : "new message"}`,
    [`${freelancerCode(f.freelancerNo)} · ${f.name}`, `${r.customerName}: ${r.origin} → ${r.destination} · ${r.departDate}`, message, paidText.trim()].filter(Boolean),
    `b2f-br-act:${r.id}:${crypto.randomUUID()}`));
  return c.json({ ok: true, status: to ?? r.status });
});

// ── Wallet: UPI QR top-ups and fare payments ────────────────────────────────

/** Approving a quote pays it from the wallet (Settings → "Pay fare quotes from the wallet"; INR quotes). */
function walletPays(s: { walletPayQuotes: boolean }, r: { currency: string }) {
  return s.walletPayQuotes && r.currency === B2F_WALLET_CURRENCY;
}

b2fRoutes.get("/wallet", async (c) => {
  const db = c.get("db");
  const fid = c.get("freelancerId");
  const [f, settings, balance, statement, topups] = await Promise.all([
    me(c), getB2fSettings(c.env, c.get("tenantId")), walletBalance(db, fid), walletStatement(db, fid),
    db.select().from(b2fWalletTopups).where(eq(b2fWalletTopups.freelancerId, fid)).orderBy(desc(b2fWalletTopups.createdAt)).limit(50),
  ]);
  return c.json({
    balance, currency: B2F_WALLET_CURRENCY, upiId: settings.upiId, payQuotes: settings.walletPayQuotes, min: TOPUP_MIN, max: TOPUP_MAX,
    note: `Wallet top-up ${freelancerCode(f.freelancerNo)}`, statement,
    topups: topups.map((t) => ({ id: t.id, amount: Number(t.amount), transactionId: t.transactionId, status: t.status, reviewNote: t.reviewNote, createdAt: t.createdAt, reviewedAt: t.reviewedAt })),
  });
});

/** UPI top-up: amount + UTR + screenshot (multipart). Staff verify in Admin → ZAMRA B2F → Wallet. */
b2fRoutes.post("/wallet/topups", async (c) => {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const fid = c.get("freelancerId");
  if (await overLimit(c, "topup", 20)) return c.json({ error: "Too many top-ups. Please try again in an hour." }, 429);
  let form: FormData;
  try { form = await c.req.formData(); } catch { return c.json({ error: "Send the top-up form with the screenshot." }, 400); }
  const amount = roundMoney(Number(clean(form.get("amount"), 20)));
  const transactionId = clean(form.get("transactionId"), 60).replace(/\s/g, "").toUpperCase();
  const file = form.get("screenshot");
  if (!Number.isFinite(amount) || amount < TOPUP_MIN || amount > TOPUP_MAX) return c.json({ error: `Enter an amount between ₹${TOPUP_MIN} and ₹${TOPUP_MAX.toLocaleString("en-IN")}.` }, 400);
  if (!/^[A-Z0-9]{6,30}$/.test(transactionId)) return c.json({ error: "Please enter the UTR / transaction ID from your UPI app (usually 12 digits)." }, 400);
  if (!(file instanceof File) || !file.size) return c.json({ error: "Please upload the payment screenshot." }, 400);
  if (!UPLOAD_TYPES.includes(file.type)) return c.json({ error: "The screenshot must be a JPG, PNG, WEBP image or a PDF." }, 400);
  if (file.size > MAX_SCREENSHOT) return c.json({ error: "The screenshot is larger than 5 MB." }, 400);
  const [[dupe], [dupeCourse], [pending]] = await Promise.all([
    db.select({ id: b2fWalletTopups.id }).from(b2fWalletTopups).where(and(eq(b2fWalletTopups.tenantId, tenantId), eq(b2fWalletTopups.transactionId, transactionId))).limit(1),
    db.select({ id: b2fPayments.id }).from(b2fPayments).where(and(eq(b2fPayments.tenantId, tenantId), eq(b2fPayments.transactionId, transactionId))).limit(1),
    db.select({ n: sql<number>`count(*)` }).from(b2fWalletTopups).where(and(eq(b2fWalletTopups.freelancerId, fid), eq(b2fWalletTopups.status, "SUBMITTED"))),
  ]);
  if (dupe || dupeCourse) return c.json({ error: "This UTR / transaction ID has already been submitted." }, 409);
  if (Number(pending?.n ?? 0) >= 5) return c.json({ error: "You have 5 top-ups waiting for verification. Please wait until they are verified." }, 409);

  const id = crypto.randomUUID();
  const ext = file.type === "application/pdf" ? "pdf" : file.type.split("/")[1];
  const key = `b2f/wallet/${tenantId}/${id}.${ext}`;
  await c.env.DOCUMENTS_R2.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  try {
    await db.insert(b2fWalletTopups).values({ id, tenantId, freelancerId: fid, amount: amount.toFixed(2), currency: B2F_WALLET_CURRENCY, transactionId,
      screenshotKey: key, screenshotType: file.type, status: "SUBMITTED" });
  } catch (e) {
    await c.env.DOCUMENTS_R2.delete(key).catch(() => {});
    if (/UNIQUE/i.test(String((e as Error).message))) return c.json({ error: "This UTR / transaction ID has already been submitted." }, 409);
    throw e;
  }
  const f = await me(c);
  c.executionCtx.waitUntil(alertStaff(c.env, db, tenantId, "Wallet top-up to verify", [`${freelancerCode(f.freelancerNo)} · ${f.name} (${f.phone})`,
    `Amount: ₹${amount.toLocaleString("en-IN")}`, `UTR: ${transactionId}`], `b2f-topup:${id}`));
  return c.json({ ok: true, topupId: id });
});

// ── Mode 2: direct booking portal access ────────────────────────────────────

b2fRoutes.get("/direct-access", async (c) => {
  const f = await me(c);
  const s = await getB2fSettings(c.env, c.get("tenantId"));
  const eligible = levelIndex(f.starLevel) >= levelIndex(s.directMinLevel);
  return c.json({ mode: f.bookingMode, eligible, minLevel: s.directMinLevel, minLevelLabel: starLabel(s.directMinLevel), criteria: s.directCriteria,
    portalUrl: f.bookingMode === "DIRECT_APPROVED" ? s.bookingPortalUrl : null });
});

b2fRoutes.post("/direct-access/apply", async (c) => {
  const db = c.get("db");
  const f = await me(c);
  const s = await getB2fSettings(c.env, c.get("tenantId"));
  if (f.bookingMode === "DIRECT_APPROVED") return c.json({ error: "You already have direct access." }, 409);
  if (f.bookingMode === "DIRECT_REQUESTED") return c.json({ error: "Your application is being reviewed." }, 409);
  if (levelIndex(f.starLevel) < levelIndex(s.directMinLevel)) return c.json({ error: `Direct access needs ${starLabel(s.directMinLevel)} or above.` }, 403);
  await db.update(b2fFreelancers).set({ bookingMode: "DIRECT_REQUESTED", updatedAt: new Date() }).where(eq(b2fFreelancers.id, f.id));
  c.executionCtx.waitUntil(alertStaff(c.env, db, c.get("tenantId"), "Direct booking access requested",
    [`${freelancerCode(f.freelancerNo)} · ${f.name} (${f.phone})`, `Ranking: ${starLabel(f.starLevel)}`], `b2f-direct:${f.id}:${Date.now()}`));
  return c.json({ ok: true, mode: "DIRECT_REQUESTED" });
});

// ── Ranking ─────────────────────────────────────────────────────────────────

b2fRoutes.get("/ranking", async (c) => {
  const f = await me(c);
  const history = await c.get("db").select({ fromLevel: b2fRankHistory.fromLevel, toLevel: b2fRankHistory.toLevel, note: b2fRankHistory.note, createdAt: b2fRankHistory.createdAt })
    .from(b2fRankHistory).where(eq(b2fRankHistory.freelancerId, f.id)).orderBy(desc(b2fRankHistory.createdAt)).limit(20);
  const scores = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
  return c.json({ starLevel: f.starLevel, starLabel: starLabel(f.starLevel), overall: overallScore(scores),
    criteria: SCORE_KEYS.map((k) => ({ key: k, label: SCORE_LABEL[k], score: scores[k] })), levels: STAR_LEVELS,
    history: history.map((h) => ({ ...h, fromLabel: h.fromLevel ? starLabel(h.fromLevel) : null, toLabel: starLabel(h.toLevel) })) });
});

// ── Notifications (bell) ────────────────────────────────────────────────────

b2fRoutes.get("/notifications", async (c) => {
  const rows = await c.get("db").select().from(b2fNotifications).where(eq(b2fNotifications.freelancerId, c.get("freelancerId"))).orderBy(desc(b2fNotifications.createdAt)).limit(100);
  return c.json({ notifications: rows.map(({ tenantId: _t, freelancerId: _f, ...n }) => n) });
});

b2fRoutes.post("/notifications/read", async (c) => {
  const b = await body(c);
  const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 200) : null;
  const conds = [eq(b2fNotifications.freelancerId, c.get("freelancerId")), isNull(b2fNotifications.readAt)];
  if (ids) conds.push(inArray(b2fNotifications.id, ids));
  await c.get("db").update(b2fNotifications).set({ readAt: new Date() }).where(and(...conds));
  return c.json({ ok: true });
});

