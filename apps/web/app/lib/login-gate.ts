// Which customer-website paths need sign-in when CUSTOMER_SIGN_IN_REQUIRED is on (middleware.ts).
// The site opens on the booking portal (home page, flight search and results stay open, Dec 2026);
// sign-in is asked only where it is needed: booking a flight, the customer account and wallet.
// The menu's "Account" link (or a direct /login visit) opens the sign-in page too.
// Payment returns, /pay and /checkout links, guest "find my booking" (/trips) and legal pages stay open.
const SIGN_IN_PREFIXES = ["/book", "/account", "/wallet"];

/** Booking hand-off links made by the WhatsApp bot / integrations API (POST /api/integrations/checkout-sessions →
 *  /book?session=<token>): the token carries the fare and travellers, so the customer books without signing in. */
export function isBookingHandoff(pathname: string, search: string): boolean {
  return pathname === "/book" && /^[A-Za-z0-9_-]{16,}$/.test(new URLSearchParams(search).get("session") ?? "");
}

export const SIGN_IN_PATH = "/login";
export const SESSION_COOKIE = "zamra_token";
/** Set after "enter with name + mobile number" (no account): lets the visitor through the gate. */
export const ENTRY_COOKIE = "zb_entry";
// Once signed in, a device stays signed in (the API session also lasts a year).
export const SESSION_DAYS = 365;

/** True when the path needs a signed-in customer. */
export function needsSignIn(pathname: string): boolean {
  return SIGN_IN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** True when the path is open to visitors without a session. */
export function isOpenPath(pathname: string): boolean {
  return !needsSignIn(pathname);
}

/** Where to send a visitor without a session, or null to let the request through. */
export function signInRedirect(pathname: string, search: string, hasSession: boolean): string | null {
  if (hasSession || isOpenPath(pathname) || isBookingHandoff(pathname, search)) return null;
  return `${SIGN_IN_PATH}?next=${encodeURIComponent(`${pathname}${search}`)}`;
}

/** The sign-in page opened straight at the email form (for customers who have an email account). */
export function emailSignInHref(next: string): string {
  return `${SIGN_IN_PATH}?email=1&next=${encodeURIComponent(next)}`;
}

/** A safe in-site path to go to after signing in (never another site). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/";
}
