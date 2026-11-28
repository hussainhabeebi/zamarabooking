// "Enter with name + mobile number" (no OTP): the customer website's sign-in page records who came in.
// This is a lead / visitor record, NOT an account: it gives no access to bookings, travellers or wallet
// (those keep their own sign-in / booking checks). docs/customer-otp-login.md.
import { siteEntries } from "@zamrabooking/db/schema";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import type { Db } from "@zamrabooking/db";
import type { Env } from "../types.js";
import { normalizePhone } from "./customer-otp.js";

export const ENTRY_PER_IP_HOUR = 20;

export type EntryResult =
  | { ok: true; phone: string; name: string; returning: boolean }
  | { ok: false; status: 400 | 429; error: string };

export function cleanName(input: string) {
  return input.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
}

/** Saves (or updates) the visitor's name and number. Limited per IP to keep the list clean. */
export async function recordEntry(env: Pick<Env, "SESSIONS_KV">, db: Db, tenantId: string, input: { name: string; phone: string }, ip: string, now = new Date()): Promise<EntryResult> {
  const name = cleanName(input.name);
  if (name.length < 2) return { ok: false, status: 400, error: "Please enter your name." };
  const phone = normalizePhone(input.phone);
  if (!phone) return { ok: false, status: 400, error: "Enter a valid mobile number with country code (e.g. +91 98765 43210)." };

  const key = `entry_rl:${tenantId}:${ip || "x"}:${now.toISOString().slice(0, 13)}`;
  const used = Number(await env.SESSIONS_KV.get(key).catch(() => null) ?? 0);
  if (used >= ENTRY_PER_IP_HOUR) return { ok: false, status: 429, error: "Too many tries. Please try again in an hour." };
  await env.SESSIONS_KV.put(key, String(used + 1), { expirationTtl: 3600 }).catch(() => {});

  const [row] = await db.insert(siteEntries).values({ tenantId, phone, name, entries: 1, firstSeenAt: now, lastSeenAt: now })
    .onConflictDoUpdate({
      target: [siteEntries.tenantId, siteEntries.phone],
      set: { name, entries: sql`${siteEntries.entries} + 1`, lastSeenAt: now },
    })
    .returning({ entries: siteEntries.entries });
  return { ok: true, phone, name, returning: (row?.entries ?? 1) > 1 };
}

/** Admin report: sign-ins last seen in the period, newest first. */
export async function listEntries(db: Db, tenantId: string, fromIso: string, toIso: string, limit: number, offset: number) {
  const where = and(eq(siteEntries.tenantId, tenantId), gte(siteEntries.lastSeenAt, new Date(fromIso)), lte(siteEntries.lastSeenAt, new Date(toIso)));
  const rows = await db.select().from(siteEntries).where(where).orderBy(desc(siteEntries.lastSeenAt)).limit(limit).offset(offset);
  const [totals] = await db.select({
    people: sql<number>`count(*)`,
    newPeople: sql<number>`sum(case when ${siteEntries.firstSeenAt} >= ${new Date(fromIso).toISOString()} then 1 else 0 end)`,
    entries: sql<number>`sum(${siteEntries.entries})`,
  }).from(siteEntries).where(where);
  return { rows, totals: { people: Number(totals?.people ?? 0), newPeople: Number(totals?.newPeople ?? 0), entries: Number(totals?.entries ?? 0) } };
}
