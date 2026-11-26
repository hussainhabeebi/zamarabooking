// Web Push (browser / mobile push notifications) without a third-party service:
// VAPID (RFC 8292) + message encryption "aes128gcm" (RFC 8291 / RFC 8188), WebCrypto only.
//
// Keys (Worker secrets): VAPID_PUBLIC_KEY (base64url, 65-byte uncompressed P-256 point),
// VAPID_PRIVATE_KEY (base64url, 32-byte private scalar), VAPID_SUBJECT (mailto: or https: contact).
// Generate once: node apps/api/scripts/vapid-keys.mjs   (docs/web-push.md)
//
// Works in Chrome / Edge / Firefox / Samsung Internet on Android and desktop, and in Safari on
// iPhone when the site is added to the home screen (iOS 16.4+).

import { SignJWT, importJWK } from "jose";
import type { Env } from "../types.js";

export interface PushSubscriptionJSON { endpoint: string; keys: { p256dh: string; auth: string } }
export interface PushMessage { title: string; body: string; url?: string; tag?: string }

// Only real browser push services (no requests to arbitrary hosts).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^push\.services\.mozilla\.com$/];

export const b64u = {
  enc(b: Uint8Array) { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); },
  dec(s: string) { const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); },
};

export function validSubscription(v: unknown): PushSubscriptionJSON | null {
  if (!v || typeof v !== "object") return null;
  const s = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof s.endpoint !== "string" || s.endpoint.length > 1000) return null;
  let url: URL;
  try { url = new URL(s.endpoint); } catch { return null; }
  if (url.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(url.hostname))) return null;
  const p256dh = s.keys?.p256dh, auth = s.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  try {
    if (b64u.dec(p256dh).length !== 65 || b64u.dec(auth).length !== 16) return null;
  } catch { return null; }
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const utf8 = (s: string) => new TextEncoder().encode(s);

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

// RFC 8291: encrypts `payload` for one subscription. Returns the request body (aes128gcm).
export async function encryptPayload(sub: PushSubscriptionJSON, payload: Uint8Array, opts: { salt?: Uint8Array; serverKeys?: CryptoKeyPair } = {}) {
  const uaPublic = b64u.dec(sub.keys.p256dh);
  const authSecret = b64u.dec(sub.keys.auth);
  const server = opts.serverKeys ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", server.publicKey) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // "public" is the WebCrypto name (the Workers type definitions call it "$public").
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as never, server.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(utf8("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

export function vapidConfigured(env: Pick<Env, "VAPID_PUBLIC_KEY" | "VAPID_PRIVATE_KEY">) {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
}

async function vapidHeader(env: Env, endpoint: string) {
  const pub = b64u.dec(env.VAPID_PUBLIC_KEY!);
  const jwk = { kty: "EC", crv: "P-256", x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)), d: env.VAPID_PRIVATE_KEY! };
  const key = await importJWK(jwk, "ES256");
  const jwt = await new SignJWT({ sub: env.VAPID_SUBJECT || "mailto:support@zamrabooking.com" })
    .setProtectedHeader({ alg: "ES256", typ: "JWT" })
    .setAudience(new URL(endpoint).origin)
    .setExpirationTime(Math.floor(Date.now() / 1000) + 12 * 3600)
    .sign(key);
  return `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`;
}

// Sends one push. `gone` = the browser unsubscribed (404 / 410): drop the subscription.
export async function sendPush(env: Env, sub: PushSubscriptionJSON, msg: PushMessage): Promise<{ ok: boolean; gone?: boolean; status?: number; error?: string }> {
  if (!vapidConfigured(env)) return { ok: false, error: "VAPID keys not set" };
  if (!validSubscription(sub)) return { ok: false, error: "Invalid subscription" };
  try {
    const body = await encryptPayload(sub, utf8(JSON.stringify(msg)));
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidHeader(env, sub.endpoint),
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
        TTL: String(24 * 3600), Urgency: "high",
      },
      body,
    });
    if (res.status === 404 || res.status === 410) return { ok: false, gone: true, status: res.status };
    if (!res.ok) return { ok: false, status: res.status, error: (await res.text().catch(() => "")).slice(0, 200) };
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
