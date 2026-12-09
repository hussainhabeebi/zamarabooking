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

test("pages that need sign-in", () => {
  for (const p of ["/", "/search", "/search/journey", "/book", "/group-fares", "/group-fares/abc", "/account", "/travel-check", "/hotels", "/insurance", "/wallet", "/signup"]) {
    assert.equal(isOpenPath(p), false, p);
  }
});

test("pages that stay open", () => {
  for (const p of ["/login", "/forgot-password", "/reset-password", "/privacy", "/terms", "/refund-policy", "/shipping-policy",
    "/contact", "/about", "/pay", "/checkout/abc123", "/checkout/payment-result", "/trips", "/sw.js", "/manifest.json",
    "/robots.txt", "/logo.png", "/hero/dubai-skyline.webp", "/_next/static/chunks/app.js", "/.well-known/apple-app-site-association"]) {
    assert.equal(isOpenPath(p), true, p);
  }
  assert.equal(isOpenPath("/loginx"), false);
  assert.equal(isOpenPath("/paying"), false);
});

test("redirect keeps where the visitor was going", () => {
  assert.equal(signInRedirect("/", "", false), "/login");
  assert.equal(signInRedirect("/search", "?origin=COK&destination=DXB", false), "/login?next=%2Fsearch%3Forigin%3DCOK%26destination%3DDXB");
  assert.equal(signInRedirect("/search", "", true), null);
  assert.equal(signInRedirect("/privacy", "", false), null);
});

test("after sign-in, only in-site paths", () => {
  assert.equal(safeNext("/search?x=1"), "/search?x=1");
  assert.equal(safeNext("//evil.example"), "/");
  assert.equal(safeNext("https://evil.example"), "/");
  assert.equal(safeNext("/login?next=/x"), "/");
  assert.equal(safeNext(null), "/");
});

test("WhatsApp / API booking hand-off links open without sign-in", () => {
  const token = "a".repeat(64);
  assert.equal(signInRedirect("/book", `?session=${token}`, false), null);
  assert.equal(signInRedirect("/book", `?session=${token}&pc=AED`, false), null);
  assert.equal(signInRedirect("/checkout/abc123", "", false), null);
  assert.equal(signInRedirect("/pay", "?b=1", false), null);
  // Not a hand-off: plain /book, an empty or odd session value still asks for sign-in.
  assert.equal(signInRedirect("/book", "", false), "/login?next=%2Fbook");
  assert.equal(signInRedirect("/book", "?session=", false), "/login?next=%2Fbook%3Fsession%3D");
  assert.equal(signInRedirect("/book", "?session=../x", false), "/login?next=%2Fbook%3Fsession%3D..%2Fx");
  assert.equal(signInRedirect("/search", `?session=${token}`, false), `/login?next=%2Fsearch%3Fsession%3D${token}`);
});
