// ZAMRA B2F (docs/b2f.md): freelancer training + ticketing support + booking management + business growth.
//
// Freelancers have their own accounts (b2f_freelancers), separate from website customers and agency users,
// and their own token (scope "b2f") that only opens /api/b2f/*. Staff work in Admin → ZAMRA B2F
// (/api/admin/b2f/*, staff section "b2f").
//
// Automated: registration + unique ID (ZB2F1001…), payment approval → course access, class and assignment
// reminders, booking status updates, follow-up reminders and a weekly performance report. Each message goes
// to the website bell (b2f_notifications) and, where set up, WhatsApp and email (existing senders, logged in
// Admin → Analytics → Notifications).

import { and, eq, inArray, isNull, lte, gte, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { SignJWT, jwtVerify } from "jose";
import type { Db } from "@zamrabooking/db";
import {
  b2fAssignments, b2fBookingEvents, b2fBookingRequests, b2fClasses, b2fCourses, b2fCustomers, b2fEnrollments,
  b2fFreelancers, b2fNotifications, b2fSubmissions, type B2fScores,
} from "@zamrabooking/db/schema";
import type { Env, Variables } from "../types.js";
import { sendCustomerWhatsApp } from "./customer-notify.js";
import { emailLayout, sendMail } from "./email.js";

// ── Constants ────────────────────────────────────────────────────────────────

export const B2F_URL = "https://b2f.zamrabooking.com";
export const TOKEN_TTL = "7d";
export const FREELANCER_NO_START = 1000;
export const REQUEST_NO_START = 1000;
export const freelancerCode = (no: number) => `ZB2F${no}`;
export const requestCode = (no: number) => `BR${no}`;

export const STAR_LEVELS = [
  { key: "STARTER", label: "Starter", min: 0 },
  { key: "STAR1",   label: "1 Star",  min: 40 },
  { key: "STAR2",   label: "2 Star",  min: 55 },
  { key: "STAR3",   label: "3 Star",  min: 70 },
  { key: "STAR4",   label: "4 Star",  min: 85 },
] as const;
export type StarLevel = (typeof STAR_LEVELS)[number]["key"];
export const STAR_KEYS = STAR_LEVELS.map((s) => s.key) as [StarLevel, ...StarLevel[]];
export const starLabel = (k: string) => STAR_LEVELS.find((s) => s.key === k)?.label ?? k;

export const SCORE_KEYS = ["training", "knowledge", "accuracy", "service", "business"] as const;
export const SCORE_LABEL: Record<(typeof SCORE_KEYS)[number], string> = {
  training: "Training completion", knowledge: "Ticketing knowledge", accuracy: "Booking accuracy",
  service: "Customer service", business: "Business performance",
};
export const EMPTY_SCORES: B2fScores = { training: 0, knowledge: 0, accuracy: 0, service: 0, business: 0 };

export const FREELANCER_STATUSES = ["PENDING", "ACTIVE", "SUSPENDED", "REJECTED"] as const;
export const BOOKING_MODES = ["CENTRAL", "DIRECT_REQUESTED", "DIRECT_APPROVED", "DIRECT_REJECTED"] as const;

export const REQUEST_STATUSES = [
  { key: "SUBMITTED",   label: "Submitted" },
  { key: "IN_PROGRESS", label: "Checking fares" },
  { key: "QUOTED",      label: "Fare quoted" },
  { key: "APPROVED",    label: "Approved by freelancer" },
  { key: "TICKETED",    label: "Ticket issued" },
  { key: "CANCELLED",   label: "Cancelled" },
  { key: "REJECTED",    label: "Not possible" },
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number]["key"];
export const REQUEST_STATUS_KEYS = REQUEST_STATUSES.map((s) => s.key) as [RequestStatus, ...RequestStatus[]];
export const OPEN_REQUEST_STATUSES: RequestStatus[] = ["SUBMITTED", "IN_PROGRESS", "QUOTED", "APPROVED"];
export const requestStatusLabel = (k: string) => REQUEST_STATUSES.find((s) => s.key === k)?.label ?? k;

export const CUSTOMER_BOOKING_STATUSES = ["ENQUIRY", "QUOTED", "BOOKED", "TRAVELLED", "LOST"] as const;
export const FOLLOW_UP_STATUSES = ["PENDING", "CONTACTED", "INTERESTED", "NOT_INTERESTED", "DONE"] as const;

export const UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
export const MATERIAL_TYPES = [...UPLOAD_TYPES, "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "video/mp4"];
export const MAX_SCREENSHOT = 5 * 1024 * 1024;
export const MAX_MATERIAL = 50 * 1024 * 1024;
export const MAX_POSTER = 8 * 1024 * 1024;

export const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/[ \t]+/g, " ").slice(0, max) : "");
export const cleanMultiline = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
export const isEmail = (v: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v);
export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "course";

// ── Settings (Admin → ZAMRA B2F → Website settings) ─────────────────────────

export interface B2fSettings {
  siteName: string;
  tagline: string;
  about: string;
  whatsapp: string;            // shown on the website (Contact Us, WhatsApp button)
  phone: string;
  email: string;
  address: string;
  staffPhones: string[];       // WhatsApp alerts for new registrations, payments and booking requests
  staffEmail: string;
  requireApproval: boolean;    // new registrations wait for staff approval before they can sign in
  paymentInstructions: string; // UPI ID, bank details…
  upiId: string;
  walletPayQuotes: boolean;    // fare quotes are paid from the freelancer's wallet when they approve
  bookingPortalUrl: string;    // mode 2: direct access for approved freelancers
  directCriteria: string;      // shown to freelancers: who can get direct access
  directMinLevel: StarLevel;   // minimum star level to apply for direct access
  weeklyReport: boolean;       // Monday performance summary to every active freelancer
}

export const DEFAULT_SETTINGS: B2fSettings = {
  siteName: "ZAMRA B2F",
  tagline: "Learn flight ticketing. Start your own freelance ticketing business.",
  about: "ZAMRA B2F by ZAMRA TRAVELS brings everything a freelance ticketing professional needs into one place: training from experienced mentors, practical ticketing, support from the ZAMRA ticketing desk for every customer booking request, and tools to grow your business.",
  whatsapp: "", phone: "", email: "", address: "",
  staffPhones: [], staffEmail: "",
  requireApproval: false,
  paymentInstructions: "Pay the course fee by UPI or bank transfer, then enter the transaction ID and upload the payment screenshot. Your course opens as soon as our team verifies the payment.",
  upiId: "",
  walletPayQuotes: true,
  bookingPortalUrl: "https://portal.zamrabooking.com",
  directCriteria: "Complete your course, reach 2 Star or above and keep a clean booking record. Our team reviews every application.",
  directMinLevel: "STAR2",
  weeklyReport: true,
};

const settingsKey = (tenantId: string) => `b2f_settings:${tenantId}`;

export async function getB2fSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<B2fSettings> {
  const saved = await env.TENANT_CACHE_KV.get(settingsKey(tenantId), "json").catch(() => null) as Partial<B2fSettings> | null;
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
}

export async function saveB2fSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, s: B2fSettings) {
  await env.TENANT_CACHE_KV.put(settingsKey(tenantId), JSON.stringify(s));
}

/** What the public website may see. */
export function publicSettings(s: B2fSettings) {
  const { staffPhones: _p, staffEmail: _e, requireApproval: _r, weeklyReport: _w, ...rest } = s;
  return rest;
}

// ── Auth ─────────────────────────────────────────────────────────────────────

export interface B2fVariables extends Variables { freelancerId: string }

export async function signB2fToken(env: Pick<Env, "JWT_SECRET">, tenantId: string, freelancerId: string) {
  return new SignJWT({ userId: freelancerId, tenantId, role: "B2F_FREELANCER", scope: "b2f" })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(TOKEN_TTL)
    .sign(new TextEncoder().encode(env.JWT_SECRET));
}

/** Freelancer routes: a valid b2f token of this tenant, for an account that is still ACTIVE. */
export const b2fAuth: MiddlewareHandler<{ Bindings: Env; Variables: B2fVariables }> = async (c, next) => {
  const h = c.req.header("Authorization") ?? "";
  if (!h.startsWith("Bearer ")) throw new HTTPException(401, { message: "Please sign in." });
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(h.slice(7), new TextEncoder().encode(c.env.JWT_SECRET)));
  } catch {
    throw new HTTPException(401, { message: "Your session has ended. Please sign in again." });
  }
  if (payload.scope !== "b2f" || payload.tenantId !== c.get("tenantId") || typeof payload.userId !== "string") {
    throw new HTTPException(401, { message: "Please sign in with your ZAMRA B2F account." });
  }
  const [f] = await c.get("db").select({ id: b2fFreelancers.id, status: b2fFreelancers.status })
    .from(b2fFreelancers).where(and(eq(b2fFreelancers.id, payload.userId), eq(b2fFreelancers.tenantId, c.get("tenantId")))).limit(1);
  if (!f) throw new HTTPException(401, { message: "Account not found. Please sign in again." });
  if (f.status !== "ACTIVE") throw new HTTPException(403, { message: f.status === "PENDING" ? "Your registration is waiting for approval." : "Your account is not active. Please contact ZAMRA B2F." });
  c.set("freelancerId", f.id);
  c.set("userRole", "B2F_FREELANCER");
  return next();
};

// ── Numbers ──────────────────────────────────────────────────────────────────

export async function nextFreelancerNo(db: Db, tenantId: string) {
  const [r] = await db.select({ n: sql<number | null>`max(${b2fFreelancers.freelancerNo})` }).from(b2fFreelancers).where(eq(b2fFreelancers.tenantId, tenantId));
  return Math.max(Number(r?.n ?? 0), FREELANCER_NO_START) + 1;
}

export async function nextRequestNo(db: Db, tenantId: string) {
  const [r] = await db.select({ n: sql<number | null>`max(${b2fBookingRequests.requestNo})` }).from(b2fBookingRequests).where(eq(b2fBookingRequests.tenantId, tenantId));
  return Math.max(Number(r?.n ?? 0), REQUEST_NO_START) + 1;
}

/** Inserts with the next number; retries when two registrations take the same number at once. */
export async function withNextNo<T>(make: () => Promise<number>, insert: (no: number) => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 5; i++) {
    const no = await make();
    try { return await insert(no); } catch (err) {
      last = err;
      if (!/UNIQUE/i.test(String((err as Error)?.message ?? err))) throw err;
    }
  }
  throw last;
}

// ── Notifications ────────────────────────────────────────────────────────────

type Freelancer = typeof b2fFreelancers.$inferSelect;

export interface FreelancerMessage {
  kind: string;
  title: string;
  body: string;
  link?: string;           // path on the B2F website, e.g. /app/bookings/…
  whatsapp?: boolean;      // default true
  email?: boolean;         // default true
  onceKey?: string;        // WhatsApp: at most once per key
}

/** Bell + WhatsApp + email. Never throws. */
export async function notifyFreelancer(env: Env, db: Db, tenantId: string, f: Pick<Freelancer, "id" | "name" | "phone" | "email">, m: FreelancerMessage) {
  const out = { web: false, whatsapp: false, email: false };
  try {
    await db.insert(b2fNotifications).values({ id: crypto.randomUUID(), tenantId, freelancerId: f.id, kind: m.kind, title: m.title, body: m.body, link: m.link ?? null });
    out.web = true;
  } catch (err) { console.error("[b2f] notification", err); }
  const url = m.link ? `${B2F_URL}${m.link}` : B2F_URL;
  if (m.whatsapp !== false && f.phone) {
    const r = await sendCustomerWhatsApp(env, db, tenantId, {
      phone: f.phone, category: "agency", onceKey: m.onceKey,
      text: `*${m.title}*\n\n${m.body}\n\n${url}\n— ZAMRA B2F`,
    }).catch(() => null);
    out.whatsapp = !!r?.ok;
  }
  if (m.email !== false && f.email) {
    const r = await sendMail(env, db, tenantId, {
      to: f.email, subject: `${m.title} — ZAMRA B2F`, category: "agency",
      html: emailLayout({ title: m.title, body: `<p>Hello ${escape(f.name)},</p><p>${escape(m.body).replace(/\n/g, "<br>")}</p>`, cta: { label: "Open ZAMRA B2F", href: url } }),
    }).catch(() => null);
    out.email = !!r?.ok;
  }
  return out;
}

/** WhatsApp (+ email) to the staff numbers in settings. Never throws. */
export async function alertStaff(env: Env, db: Db, tenantId: string, title: string, lines: string[], onceKey: string) {
  const s = await getB2fSettings(env, tenantId);
  const text = `*ZAMRA B2F — ${title}*\n\n${lines.join("\n")}\n\nhttps://admin.zamrabooking.com/b2f`;
  await Promise.all(s.staffPhones.map((phone) => sendCustomerWhatsApp(env, db, tenantId, { phone, text, category: "staff", onceKey: `${onceKey}:${phone}` }).catch(() => null)));
  if (s.staffEmail && isEmail(s.staffEmail)) {
    await sendMail(env, db, tenantId, {
      to: s.staffEmail, subject: `ZAMRA B2F — ${title}`, category: "admin",
      html: emailLayout({ title, body: lines.map((l) => `<p style="margin:0 0 6px">${escape(l)}</p>`).join(""), cta: { label: "Open Admin", href: "https://admin.zamrabooking.com/b2f" } }),
      idempotencyKey: onceKey,
    }).catch(() => null);
  }
}

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));

// ── Booking request timeline ─────────────────────────────────────────────────

export async function addBookingEvent(db: Db, e: { tenantId: string; requestId: string; actor: "FREELANCER" | "STAFF" | "SYSTEM"; actorId?: string | null; text?: string | null; fromStatus?: string | null; toStatus?: string | null }) {
  await db.insert(b2fBookingEvents).values({ id: crypto.randomUUID(), tenantId: e.tenantId, requestId: e.requestId, actor: e.actor, actorId: e.actorId ?? null,
    text: e.text ?? null, fromStatus: e.fromStatus ?? null, toStatus: e.toStatus ?? null });
}

// ── Course progress & star ranking ───────────────────────────────────────────

export const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));

export function normalizeScores(v: unknown): B2fScores {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return Object.fromEntries(SCORE_KEYS.map((k) => [k, clamp(Number(o[k] ?? 0))])) as unknown as B2fScores;
}

export const overallScore = (s: B2fScores) => clamp(SCORE_KEYS.reduce((a, k) => a + s[k], 0) / SCORE_KEYS.length);

export function levelForScore(score: number): StarLevel {
  let out: StarLevel = "STARTER";
  for (const l of STAR_LEVELS) if (score >= l.min) out = l.key;
  return out;
}

export const levelIndex = (k: string) => Math.max(0, STAR_LEVELS.findIndex((s) => s.key === k));

/**
 * Suggested scores from what the platform knows. Customer service stays as staff set it (nothing measures
 * it here); the others are measured:
 *   training  — classes completed in active courses (+ courses completed)
 *   knowledge — average assignment score (staff-reviewed)
 *   accuracy  — requests that ended ticketed vs cancelled / rejected
 *   business  — tickets issued in the last 90 days (20 or more = 100)
 */
export async function measuredScores(db: Db, tenantId: string, freelancerId: string, current: B2fScores | null): Promise<B2fScores> {
  const enrollments = await db.select({ courseId: b2fEnrollments.courseId, done: b2fEnrollments.completedClasses, status: b2fEnrollments.status })
    .from(b2fEnrollments).where(and(eq(b2fEnrollments.freelancerId, freelancerId), eq(b2fEnrollments.status, "ACTIVE")));
  let training = 0;
  if (enrollments.length) {
    const ids = enrollments.map((e) => e.courseId);
    const counts = await db.select({ courseId: b2fClasses.courseId, n: sql<number>`count(*)` }).from(b2fClasses).where(inArray(b2fClasses.courseId, ids)).groupBy(b2fClasses.courseId);
    const total = counts.reduce((a, r) => a + Number(r.n), 0);
    const done = enrollments.reduce((a, e) => a + (e.done?.length ?? 0), 0);
    training = total ? (done / total) * 100 : 0;
  }
  const [sub] = await db.select({ avg: sql<number | null>`avg(1.0 * ${b2fSubmissions.score} / nullif(${b2fAssignments.maxScore}, 0))` })
    .from(b2fSubmissions).innerJoin(b2fAssignments, eq(b2fAssignments.id, b2fSubmissions.assignmentId))
    .where(and(eq(b2fSubmissions.freelancerId, freelancerId), eq(b2fSubmissions.status, "REVIEWED")));
  const knowledge = sub?.avg === null || sub?.avg === undefined ? current?.knowledge ?? 0 : Number(sub.avg) * 100;

  const rows = await db.select({ status: b2fBookingRequests.status, n: sql<number>`count(*)` }).from(b2fBookingRequests)
    .where(eq(b2fBookingRequests.freelancerId, freelancerId)).groupBy(b2fBookingRequests.status);
  const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  const ticketed = by.TICKETED ?? 0;
  const failed = (by.CANCELLED ?? 0) + (by.REJECTED ?? 0);
  const accuracy = ticketed + failed ? (ticketed / (ticketed + failed)) * 100 : current?.accuracy ?? 0;

  const since = new Date(Date.now() - 90 * 86_400_000);
  const [recent] = await db.select({ n: sql<number>`count(*)` }).from(b2fBookingRequests)
    .where(and(eq(b2fBookingRequests.freelancerId, freelancerId), eq(b2fBookingRequests.status, "TICKETED"), gte(b2fBookingRequests.ticketedAt, since)));
  const business = Math.min(100, Number(recent?.n ?? 0) * 5);

  void tenantId;
  return normalizeScores({ training, knowledge, accuracy, service: current?.service ?? 0, business });
}

// ── Automation (hourly cron, src/index.ts) ───────────────────────────────────

const fmtWhen = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function activeStudents(db: Db, courseId: string) {
  return db.select({ id: b2fFreelancers.id, name: b2fFreelancers.name, phone: b2fFreelancers.phone, email: b2fFreelancers.email, tenantId: b2fFreelancers.tenantId, done: b2fEnrollments.completedClasses })
    .from(b2fEnrollments).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fEnrollments.freelancerId))
    .where(and(eq(b2fEnrollments.courseId, courseId), eq(b2fEnrollments.status, "ACTIVE"), eq(b2fFreelancers.status, "ACTIVE")));
}

/**
 * Runs every hour. Each reminder is marked when sent, so it goes once:
 *   class reminders      — a day before (classes 20–28 h away) and shortly before (classes within 2 h)
 *   assignment reminders — due within 24 h, to students who have not submitted
 *   quote reminders      — a fare quoted more than 24 h ago that the freelancer has not answered
 *   follow-up reminders  — customers whose follow-up date is today (once a day, 9–10 am IST)
 *   weekly report        — Mondays 9–10 am IST, if switched on
 */
export async function runB2fAutomation(env: Env, db: Db) {
  const now = new Date();
  const res = { classDay: 0, classHour: 0, assignments: 0, quotes: 0, followUps: 0, weekly: 0 };

  // Class reminders.
  const soon = await db.select({ c: b2fClasses, course: b2fCourses.title }).from(b2fClasses).innerJoin(b2fCourses, eq(b2fCourses.id, b2fClasses.courseId))
    .where(and(eq(b2fClasses.kind, "LIVE"), gte(b2fClasses.scheduledAt, now), lte(b2fClasses.scheduledAt, new Date(now.getTime() + 28 * 3_600_000))));
  for (const { c, course } of soon) {
    const hoursAway = (c.scheduledAt!.getTime() - now.getTime()) / 3_600_000;
    const day = hoursAway >= 20 && !c.reminderDayAt;
    const hour = hoursAway <= 2 && !c.reminderHourAt;
    if (!day && !hour) continue;
    await db.update(b2fClasses).set(hour ? { reminderHourAt: now, ...(c.reminderDayAt ? {} : { reminderDayAt: now }) } : { reminderDayAt: now }).where(eq(b2fClasses.id, c.id));
    for (const s of await activeStudents(db, c.courseId)) {
      await notifyFreelancer(env, db, s.tenantId, s, {
        kind: "CLASS_REMINDER", link: `/app/courses/${c.courseId}`, email: day, onceKey: `b2f-class:${c.id}:${hour ? "h" : "d"}:${s.id}`,
        title: hour ? `Class starts soon: ${c.title}` : `Class tomorrow: ${c.title}`,
        body: `${course} — ${c.title}\n${fmtWhen(c.scheduledAt!)} (${c.durationMin} min)${c.meetingUrl ? `\nJoin: ${c.meetingUrl}` : ""}`,
      });
    }
    if (hour) res.classHour++; else res.classDay++;
  }

  // Assignment reminders.
  const due = await db.select({ a: b2fAssignments, course: b2fCourses.title }).from(b2fAssignments).innerJoin(b2fCourses, eq(b2fCourses.id, b2fAssignments.courseId))
    .where(and(isNull(b2fAssignments.reminderAt), gte(b2fAssignments.dueAt, now), lte(b2fAssignments.dueAt, new Date(now.getTime() + 24 * 3_600_000))));
  for (const { a, course } of due) {
    await db.update(b2fAssignments).set({ reminderAt: now }).where(eq(b2fAssignments.id, a.id));
    const submitted = new Set((await db.select({ f: b2fSubmissions.freelancerId }).from(b2fSubmissions).where(eq(b2fSubmissions.assignmentId, a.id))).map((r) => r.f));
    for (const s of await activeStudents(db, a.courseId)) {
      if (submitted.has(s.id)) continue;
      await notifyFreelancer(env, db, s.tenantId, s, {
        kind: "ASSIGNMENT_REMINDER", link: `/app/courses/${a.courseId}`, onceKey: `b2f-assign:${a.id}:${s.id}`,
        title: `Assignment due: ${a.title}`, body: `${course} — "${a.title}" is due ${fmtWhen(a.dueAt!)}. Submit it from My Courses.`,
      });
    }
    res.assignments++;
  }

  // Quotes waiting for the freelancer.
  const waiting = await db.select({ r: b2fBookingRequests, f: b2fFreelancers }).from(b2fBookingRequests).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fBookingRequests.freelancerId))
    .where(and(eq(b2fBookingRequests.status, "QUOTED"), isNull(b2fBookingRequests.quoteReminderAt), lte(b2fBookingRequests.quotedAt, new Date(now.getTime() - 24 * 3_600_000)))).limit(100);
  for (const { r, f } of waiting) {
    await db.update(b2fBookingRequests).set({ quoteReminderAt: now }).where(eq(b2fBookingRequests.id, r.id));
    await notifyFreelancer(env, db, r.tenantId, f, {
      kind: "FOLLOW_UP", link: `/app/bookings/${r.id}`, email: false, onceKey: `b2f-quote:${r.id}`,
      title: `Fare waiting for your customer — ${requestCode(r.requestNo)}`,
      body: `${r.customerName}: ${r.origin} → ${r.destination} on ${r.departDate}. The quoted fare may change; approve it or tell us to cancel.`,
    });
    res.quotes++;
  }

  // Customer follow-ups and the weekly report: once a day around 9 am IST.
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  if (ist.getUTCHours() === 9) {
    const today = ist.toISOString().slice(0, 10);
    const rows = await db.select({ f: b2fFreelancers, n: sql<number>`count(*)`, names: sql<string>`group_concat(${b2fCustomers.name}, ', ')` })
      .from(b2fCustomers).innerJoin(b2fFreelancers, eq(b2fFreelancers.id, b2fCustomers.freelancerId))
      .where(and(eq(b2fCustomers.followUpAt, today), inArray(b2fCustomers.followUpStatus, ["PENDING", "CONTACTED", "INTERESTED"]), eq(b2fFreelancers.status, "ACTIVE")))
      .groupBy(b2fFreelancers.id);
    for (const { f, n, names } of rows) {
      await notifyFreelancer(env, db, f.tenantId, f, {
        kind: "FOLLOW_UP", link: "/app/customers?followup=today", email: false, onceKey: `b2f-follow:${f.id}:${today}`,
        title: `${n} customer follow-up${Number(n) === 1 ? "" : "s"} today`, body: `Follow up today: ${String(names).slice(0, 300)}`,
      });
      res.followUps++;
    }
    if (ist.getUTCDay() === 1) res.weekly = await sendWeeklyReports(env, db, today);
  }
  return res;
}

async function sendWeeklyReports(env: Env, db: Db, today: string) {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const freelancers = await db.select().from(b2fFreelancers).where(eq(b2fFreelancers.status, "ACTIVE"));
  let sent = 0;
  const settingsCache = new Map<string, B2fSettings>();
  for (const f of freelancers) {
    let s = settingsCache.get(f.tenantId);
    if (!s) { s = await getB2fSettings(env, f.tenantId); settingsCache.set(f.tenantId, s); }
    if (!s.weeklyReport) continue;
    const rows = await db.select({ status: b2fBookingRequests.status, n: sql<number>`count(*)` }).from(b2fBookingRequests)
      .where(and(eq(b2fBookingRequests.freelancerId, f.id), gte(b2fBookingRequests.createdAt, since))).groupBy(b2fBookingRequests.status);
    const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
    const total = rows.reduce((a, r) => a + Number(r.n), 0);
    const [cust] = await db.select({ n: sql<number>`count(*)` }).from(b2fCustomers).where(and(eq(b2fCustomers.freelancerId, f.id), gte(b2fCustomers.createdAt, since)));
    const scores = f.scores ? normalizeScores(f.scores) : EMPTY_SCORES;
    await notifyFreelancer(env, db, f.tenantId, f, {
      kind: "REPORT", link: "/app/ranking", whatsapp: true, email: true, onceKey: `b2f-weekly:${f.id}:${today}`,
      title: "Your weekly performance report",
      body: `Last 7 days: ${total} booking request(s), ${by.TICKETED ?? 0} ticketed, ${Number(cust?.n ?? 0)} new customer(s).\nRanking: ${starLabel(f.starLevel)} · overall score ${overallScore(scores)}/100.`,
    });
    sent++;
  }
  return sent;
}

