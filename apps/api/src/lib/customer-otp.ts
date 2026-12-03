// Customer sign-in with mobile number + one-time code (docs/customer-otp-login.md).
//
//   requestOtp → a 6-digit code by SMS (lib/sms.ts) or, without an SMS provider, by WhatsApp
//                (lib/otp-whatsapp.ts); valid 10 minutes, kept only as a hash in SESSIONS_KV.
//   verifyOtp  → at most 5 wrong tries per code; signs in the customer with this number, or creates the
//                account (name required) on first sign-in. Business accounts (agents, staff) are refused.
// Limits: one code per number every 30 s and 5 per hour; 30 requests per IP per hour.
import type { Env } from "../types.js";
import { smsSender } from "./sms.js";

export const OTP_TTL_SECONDS = 600;
export const OTP_MAX_TRIES = 5;
export const OTP_RESEND_SECONDS = 30;
export const OTP_PER_HOUR = 5;
export const OTP_PER_IP_HOUR = 30;

/** The SMS text. It must match the template approved on the DLT portal word for word. */
export const otpMessage = (code: string) => `${code} is your ZamraBooking login code. Valid for 10 minutes. Do not share it with anyone.`;

/** How a code reaches the customer. */
export interface OtpSender {
  channel: "sms" | "whatsapp";
  name: string;
  /** Sends the code. Throws on failure. */
  send(phone: string, code: string): Promise<void>;
}

export function smsOtpSender(env: Pick<Env, "ENVIRONMENT"> & { SMS_PROVIDER?: string }): OtpSender | null {
  const sms = smsSender(env);
  return sms ? { channel: "sms", name: sms.name, send: (phone, code) => sms.send(phone, otpMessage(code)) } : null;
}

/**
 * Normalises a mobile number to E.164 (+<country><number>). Plain 10-digit Indian mobiles, 0-prefixed
 * and 91-prefixed Indian numbers become +91…; numbers with + or 00 keep their country code.
 */
export function normalizePhone(input: string): string | null {
  const raw = input.trim();
  let digits = raw.replace(/[\s\-().]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (digits.startsWith("+")) {
    const d = digits.slice(1);
    return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
  }
  if (!/^\d+$/.test(digits)) return null;
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  return null;
}

/** Ways the same number may already be saved on an account (accounts made before numbers were normalised). */
export function phoneVariants(e164: string): string[] {
  const out = new Set([e164, e164.slice(1)]);
  if (e164.startsWith("+91") && e164.length === 13) {
    const local = e164.slice(3);
    out.add(local); out.add(`0${local}`); out.add(`+91 ${local}`);
  }
  return [...out];
}

const enc = new TextEncoder();
async function hashCode(secret: string, phone: string, code: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`otp:${phone}:${code}`)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const sixDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");

type OtpEnv = Pick<Env, "SESSIONS_KV" | "JWT_SECRET" | "ENVIRONMENT"> & { SMS_PROVIDER?: string };
interface Stored { hash: string; tries: number; sentAt: number }
const codeKey = (t: string, p: string) => `cotp:${t}:${p}`;
const hourKey = (kind: string, t: string, id: string) => `cotp_rl:${kind}:${t}:${id}:${new Date().toISOString().slice(0, 13)}`;

export type OtpRequestResult =
  | { ok: true; resendAfter: number; expiresIn: number; channel: "sms" | "whatsapp" }
  | { ok: false; status: 400 | 429 | 502 | 503; error: string; retryAfter?: number };

export async function requestOtp(
  env: OtpEnv, tenantId: string, phoneInput: string, ip: string, now = Date.now(), sender: OtpSender | null = smsOtpSender(env),
): Promise<OtpRequestResult> {
  const phone = normalizePhone(phoneInput);
  if (!phone) return { ok: false, status: 400, error: "Enter a valid mobile number with country code (e.g. +91 98765 43210)." };
  if (!sender) return { ok: false, status: 503, error: "Sign-in by code isn't available yet. Please sign in with email." };

  const kv = env.SESSIONS_KV;
  const prev = await kv.get(codeKey(tenantId, phone), "json").catch(() => null) as Stored | null;
  if (prev && now - prev.sentAt < OTP_RESEND_SECONDS * 1000) {
    const wait = Math.ceil((OTP_RESEND_SECONDS * 1000 - (now - prev.sentAt)) / 1000);
    return { ok: false, status: 429, error: `Please wait ${wait} seconds before asking for a new code.`, retryAfter: wait };
  }
  for (const [kind, id, max] of [["phone", phone, OTP_PER_HOUR], ["ip", ip || "x", OTP_PER_IP_HOUR]] as const) {
    const used = Number(await kv.get(hourKey(kind, tenantId, id)).catch(() => null) ?? 0);
    if (used >= max) return { ok: false, status: 429, error: "Too many codes requested. Please try again in an hour." };
  }

  const code = sixDigits();
  try {
    await sender.send(phone, code);
  } catch (err) {
    console.error("[customer-otp] code not sent", sender.name, err instanceof Error ? err.message : err);
    return { ok: false, status: 502, error: "We couldn't send the code. Please try again in a minute." };
  }
  await kv.put(codeKey(tenantId, phone), JSON.stringify({ hash: await hashCode(env.JWT_SECRET, phone, code), tries: 0, sentAt: now } satisfies Stored), { expirationTtl: OTP_TTL_SECONDS });
  for (const [kind, id] of [["phone", phone], ["ip", ip || "x"]] as const) {
    const k = hourKey(kind, tenantId, id);
    const used = Number(await kv.get(k).catch(() => null) ?? 0);
    await kv.put(k, String(used + 1), { expirationTtl: 3600 }).catch(() => {});
  }
  return { ok: true, resendAfter: OTP_RESEND_SECONDS, expiresIn: OTP_TTL_SECONDS, channel: sender.channel };
}

export type OtpCheck = { ok: true; phone: string } | { ok: false; error: string };

/** Checks the code; on success it is deleted (one use). Wrong codes count towards OTP_MAX_TRIES. */
export async function checkOtp(env: OtpEnv, tenantId: string, phoneInput: string, code: string): Promise<OtpCheck> {
  const phone = normalizePhone(phoneInput);
  if (!phone || !/^\d{6}$/.test(code)) return { ok: false, error: "Enter the 6-digit code we sent." };
  const kv = env.SESSIONS_KV;
  const key = codeKey(tenantId, phone);
  const stored = await kv.get(key, "json").catch(() => null) as Stored | null;
  if (!stored) return { ok: false, error: "This code has expired. Please ask for a new one." };
  if (!sameText(stored.hash, await hashCode(env.JWT_SECRET, phone, code))) {
    const tries = stored.tries + 1;
    if (tries >= OTP_MAX_TRIES) {
      await kv.delete(key);
      return { ok: false, error: "Too many wrong codes. Please ask for a new one." };
    }
    await kv.put(key, JSON.stringify({ ...stored, tries }), { expirationTtl: OTP_TTL_SECONDS });
    return { ok: false, error: `That code is not right. ${OTP_MAX_TRIES - tries} tries left.` };
  }
  await kv.delete(key);
  return { ok: true, phone };
}
