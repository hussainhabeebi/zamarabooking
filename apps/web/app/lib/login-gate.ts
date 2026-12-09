// Which customer-website paths need sign-in when CUSTOMER_SIGN_IN_REQUIRED is on (middleware.ts).
// Kept open: the sign-in pages themselves, legal pages (checked by PhonePe, Meta and Google Ads),
// payment returns and payment / e-ticket links sent by WhatsApp or email, guest "find my booking",
// and the files the site needs to run (service worker, manifest, robots, icons).
const OPEN_PREFIXES = [
  "/login", "/forgot-password", "/reset-password",
  "/privacy", "/terms", "/refund-policy", "/shipping-policy", "/contact", "/about",
  "/pay", "/checkout", "/trips", "/visa/status", "/admin",
  "/api/", "/_next/", "/.well-known/",
];
const OPEN_FILES = ["/sw.js", "/manifest.json", "/robots.txt", "/sitemap.xml", "/favicon.ico", "/icon.png", "/apple-icon.png"];

export const SIGN_IN_PATH = "/login";
export const SESSION_COOKIE = "zamra_token";
/** Set after "enter with name + mobile number" (no account): lets the visitor through the gate. */
export const ENTRY_COOKIE = "zb_entry";
// Once signed in, a device stays signed in (the API session also lasts a year).
export const SESSION_DAYS = 365;

/** Booking hand-off links made by the WhatsApp bot / integrations API (POST /api/integrations/checkout-sessions →
 *  /book?session=<token>): the token carries the fare and travellers, so the customer books without signing in. */
export function isBookingHandoff(pathname: string, search: string): boolean {
  return pathname === "/book" && /^[A-Za-z0-9_-]{16,}$/.test(new URLSearchParams(search).get("session") ?? "");
}

export function isOpenPath(pathname: string): boolean {
  if (OPEN_FILES.includes(pathname)) return true;
  if (/\.(?:png|jpe?g|gif|webp|svg|ico|txt|xml|json|js|css|woff2?|webmanifest|map)$/i.test(pathname)) return true;
  return OPEN_PREFIXES.some((p) => pathname === p.replace(/\/$/, "") || pathname.startsWith(p.endsWith("/") ? p : `${p}/`) || pathname === p);
}

/** Where to send a visitor without a session, or null to let the request through. */
export function signInRedirect(pathname: string, search: string, hasSession: boolean): string | null {
  if (hasSession || isOpenPath(pathname) || isBookingHandoff(pathname, search)) return null;
  const next = `${pathname}${search}`;
  return next === "/" ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}

/** The sign-in page opened straight at the email form (for customers who have an email account). */
export function emailSignInHref(next: string): string {
  return `${SIGN_IN_PATH}?email=1&next=${encodeURIComponent(next)}`;
}

/** A safe in-site path to go to after signing in (never another site). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}
