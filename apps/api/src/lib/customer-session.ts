// Website customer sessions (docs/customer-otp-login.md).
//
// One KV record per customer, `session:<userId>`, holding the devices currently signed in (newest last,
// at most MAX_CUSTOMER_DEVICES). Signing in on a phone no longer signs the laptop out; the oldest device
// is dropped once the limit is reached. A password reset, an admin deactivating the account, or the
// record being deleted signs out every device. `sessionId` (the newest) is kept for older readers.
import type { Env } from "../types.js";

export const MAX_CUSTOMER_DEVICES = 5;

export interface CustomerSessionRecord {
  userId: string;
  tenantId: string;
  role: "CUSTOMER";
  sessionId?: string;
  sessions?: { id: string; exp: number }[];   // exp: epoch ms
}

/** Is this session id one of the customer's signed-in devices? */
export function customerSessionValid(rec: Partial<CustomerSessionRecord> | null | undefined, sessionId: string | undefined, now = Date.now()): boolean {
  if (!rec || !sessionId) return false;
  if (Array.isArray(rec.sessions)) return rec.sessions.some((s) => s.id === sessionId && s.exp > now);
  return rec.sessionId === sessionId;   // record written before device lists
}

export async function saveCustomerSession(
  kv: Env["SESSIONS_KV"], userId: string, tenantId: string, sessionId: string, seconds: number,
  opts: { replaceOthers?: boolean } = {}, now = Date.now(),
): Promise<void> {
  const key = `session:${userId}`;
  let sessions: { id: string; exp: number }[] = [];
  if (!opts.replaceOthers) {
    const prev = await kv.get(key, "json").catch(() => null) as Partial<CustomerSessionRecord> | null;
    if (prev && prev.tenantId === tenantId) {
      if (Array.isArray(prev.sessions)) sessions = prev.sessions.filter((s) => s && typeof s.id === "string" && s.exp > now);
      // A record from before device lists: keep that device for at most a day (its old token lasts 1 day).
      else if (prev.sessionId) sessions = [{ id: prev.sessionId, exp: now + 86_400_000 }];
    }
  }
  sessions = [...sessions.filter((s) => s.id !== sessionId), { id: sessionId, exp: now + seconds * 1000 }].slice(-MAX_CUSTOMER_DEVICES);
  const ttl = Math.max(60, Math.ceil((Math.max(...sessions.map((s) => s.exp)) - now) / 1000));
  const rec: CustomerSessionRecord = { userId, tenantId, role: "CUSTOMER", sessionId, sessions };
  await kv.put(key, JSON.stringify(rec), { expirationTtl: ttl });
}

/** Signs out one device (website "Sign out"); the customer's other devices stay signed in. */
export async function endCustomerSession(kv: Env["SESSIONS_KV"], userId: string, sessionId: string | undefined, now = Date.now()): Promise<void> {
  const key = `session:${userId}`;
  const prev = await kv.get(key, "json").catch(() => null) as Partial<CustomerSessionRecord> | null;
  const left = Array.isArray(prev?.sessions) ? prev!.sessions!.filter((s) => s.id !== sessionId && s.exp > now) : [];
  if (!prev || prev.role !== "CUSTOMER" || !sessionId || !left.length) { await kv.delete(key); return; }
  const ttl = Math.max(60, Math.ceil((Math.max(...left.map((s) => s.exp)) - now) / 1000));
  await kv.put(key, JSON.stringify({ ...prev, sessionId: left.at(-1)!.id, sessions: left }), { expirationTtl: ttl });
}

/** Website customer sessions (code, Google, email, sign-up, password reset) last a year on a device. */
export const CUSTOMER_SESSION_DAYS = 365;
