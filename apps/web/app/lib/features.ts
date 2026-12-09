// Website sections switched off for now. Set to true to show them again.
// Hotels: the hotel pages still work by direct link; only the links to them are hidden.
export const HOTELS_ENABLED = false;
// Customer wallet: hidden from the website (the /wallet page and "Pay from wallet" at checkout).
// Nothing changes on the server: balances stay as they are, and refunds of bookings already paid
// from the wallet still go back to the wallet.
export const WALLET_ENABLED = false;

// Customer sign-in first (docs/customer-otp-login.md): every page of the customer website asks the visitor
// to sign in first (name + mobile number while SIGN_IN_METHOD is "mobile"), except the pages in
// lib/login-gate.ts. ON again from Dec 2026 (mobile number + WhatsApp code; a device stays signed in for a year).
// Since 9 Dec 2026 only booking (/book), account and wallet need sign-in: the home page is the open booking portal.
// Set to false to open the site without sign-in.
export const CUSTOMER_SIGN_IN_REQUIRED = true;
// How the sign-in page signs visitors in (client's choice, Nov 2026):
//   "mobile" — name + mobile number only, no code (a visitor record, not an account; POST /api/auth/customer/enter)
//   "otp"    — mobile number + one-time code by WhatsApp (template set in Admin) or SMS when a provider is set up.
// "otp" again (4 Dec 2026): codes were blocked by a missing payment method on the WhatsApp account; fixed and
// a code was received at /login?new=1&otp=1. To roll back, set this to "mobile".
export const SIGN_IN_METHOD: "mobile" | "otp" = "otp";

