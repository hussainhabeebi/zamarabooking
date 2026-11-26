import test from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, createECDH, createHmac, createDecipheriv, verify as nodeVerify } from "node:crypto";
import { b64u, encryptPayload, sendPush, validSubscription } from "../src/lib/web-push.js";

// The browser side, written with node:crypto (independent of the WebCrypto code under test).
function browserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = new Uint8Array(16).map(() => Math.floor(Math.random() * 256));
  return { ecdh, sub: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: b64u.enc(ecdh.getPublicKey()), auth: b64u.enc(auth) } }, auth };
}
const hmac = (key: Buffer | Uint8Array, data: Buffer | Uint8Array) => createHmac("sha256", key).update(data).digest();
const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Buffer, len: number) => hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, len);

function browserDecrypt(ecdh: ReturnType<typeof createECDH>, auth: Uint8Array, body: Uint8Array) {
  const salt = body.subarray(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  const shared = ecdh.computeSecret(asPublic);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, "last-record padding delimiter");
  return { rs, idlen, text: plain.subarray(0, plain.length - 1).toString("utf8") };
}

test("aes128gcm payload decrypts in the browser (RFC 8291)", async () => {
  const { ecdh, sub, auth } = browserKeys();
  const body = await encryptPayload(sub, new TextEncoder().encode(JSON.stringify({ title: "Price drop ✈️ CCJ → DXB", body: "₹18,500" })));
  const out = browserDecrypt(ecdh, auth, body);
  assert.equal(out.rs, 4096);
  assert.equal(out.idlen, 65);
  assert.deepEqual(JSON.parse(out.text), { title: "Price drop ✈️ CCJ → DXB", body: "₹18,500" });
});

test("subscriptions: only real push services, correct key sizes", () => {
  const { sub } = browserKeys();
  assert.ok(validSubscription(sub));
  assert.ok(validSubscription({ ...sub, endpoint: "https://web.push.apple.com/QGx" }));
  assert.equal(validSubscription({ ...sub, endpoint: "https://evil.example.com/x" }), null);
  assert.equal(validSubscription({ ...sub, endpoint: "http://fcm.googleapis.com/x" }), null);
  assert.equal(validSubscription({ ...sub, keys: { ...sub.keys, auth: b64u.enc(new Uint8Array(8)) } }), null);
});

test("sendPush: VAPID header signed with the configured key; 410 = unsubscribed", async () => {
  const server = createECDH("prime256v1"); server.generateKeys();
  const env: any = { VAPID_PUBLIC_KEY: b64u.enc(server.getPublicKey()), VAPID_PRIVATE_KEY: b64u.enc(server.getPrivateKey()), VAPID_SUBJECT: "mailto:ops@example.com" };
  const { sub } = browserKeys();
  const real = globalThis.fetch;
  let seen: any;
  globalThis.fetch = (async (url: string, init: any) => { seen = { url, init }; return new Response(null, { status: 201 }); }) as any;
  try {
    assert.deepEqual(await sendPush(env, sub, { title: "t", body: "b" }), { ok: true, status: 201 });
    assert.equal(seen.init.headers["Content-Encoding"], "aes128gcm");
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(seen.init.headers.Authorization)!;
    assert.equal(m[2], env.VAPID_PUBLIC_KEY);
    const [h, p, s] = m[1]!.split(".");
    const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
    assert.equal(claims.aud, "https://fcm.googleapis.com");
    assert.equal(claims.sub, "mailto:ops@example.com");
    const pub = b64u.dec(env.VAPID_PUBLIC_KEY);
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33)) }, format: "jwk" });
    assert.ok(nodeVerify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url")));
    globalThis.fetch = (async () => new Response(null, { status: 410 })) as any;
    assert.deepEqual(await sendPush(env, sub, { title: "t", body: "b" }), { ok: false, gone: true, status: 410 });
  } finally { globalThis.fetch = real; }
});
