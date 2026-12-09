// Sign-in-first rules (app/lib/login-gate.ts). Run: node --test test/login-gate.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { readFileSync } = require("node:fs");
const ts = require(path.resolve(__dirname, "../node_modules/typescript"));
const src = readFileSync(path.resolve(__dirname, "../app/lib/login-gate.ts"), "utf8");
const mod = { exports: {} };
new Function("module", "exports", ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(mod, mod.exports);
const { isOpenPath, signInRedirect, safeNext } = mod.exports;

test("only booking, account and wallet need sign-in", () => {
  for (const p of ["/book", "/book/x", "/account", "/account/travellers", "/wallet"]) {
    assert.equal(isOpenPath(p), false, p);
  }
});

test("pages that stay open", () => {
  for (const p of ["/", "/search", "/search/journey", "/group-fares", "/group-fares/abc", "/travel-check", "/hotels",
    "/insurance", "/visa", "/login", "/forgot-password", "/reset-password", "/privacy", "/terms", "/refund-policy", "/shipping-policy",
    "/contact", "/about", "/pay", "/checkout/abc123", "/checkout/payment-result", "/trips", "/sw.js", "/manifest.json",
    "/robots.txt", "/logo.png", "/hero/dubai-skyline.webp", "/_next/static/chunks/app.js", "/.well-known/apple-app-site-association"]) {
    assert.equal(isOpenPath(p), true, p);
  }
  assert.equal(isOpenPath("/booking-info"), true);
  assert.equal(isOpenPath("/accounts"), true);
});

test("redirect keeps where the visitor was going", () => {
  assert.equal(signInRedirect("/", "", false), null);
  assert.equal(signInRedirect("/search", "?origin=COK&destination=DXB", false), null);
  assert.equal(signInRedirect("/book", "?fare=abc&adults=1", false), "/login?next=%2Fbook%3Ffare%3Dabc%26adults%3D1");
  assert.equal(signInRedirect("/account", "", false), "/login?next=%2Faccount");
  assert.equal(signInRedirect("/book", "", true), null);
});

test("WhatsApp / API booking hand-off links open without sign-in", () => {
  const token = "a".repeat(64);
  assert.equal(signInRedirect("/book", `?session=${token}`, false), null);
  assert.equal(signInRedirect("/book", `?session=${token}&pc=AED`, false), null);
  assert.equal(signInRedirect("/checkout/abc123", "", false), null);
  assert.equal(signInRedirect("/pay", "?b=1", false), null);
  // Not a hand-off: an empty or odd session value still asks for sign-in.
  assert.equal(signInRedirect("/book", "?session=", false), "/login?next=%2Fbook%3Fsession%3D");
  assert.equal(signInRedirect("/book", "?session=../x", false), "/login?next=%2Fbook%3Fsession%3D..%2Fx");
  assert.equal(signInRedirect("/account", `?session=${token}`, false), `/login?next=%2Faccount%3Fsession%3D${token}`);
  assert.equal(signInRedirect("/privacy", "", false), null);
});

test("after sign-in, only in-site paths", () => {
  assert.equal(safeNext("/search?x=1"), "/search?x=1");
  assert.equal(safeNext("//evil.example"), "/");
  assert.equal(safeNext("https://evil.example"), "/");
  assert.equal(safeNext("/login?next=/x"), "/");
  assert.equal(safeNext(null), "/");
});
