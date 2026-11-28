// Website sections switched off for now. Set to true to show them again.
// Hotels: the hotel pages still work by direct link; only the links to them are hidden.
export const HOTELS_ENABLED = false;
// Customer wallet: hidden from the website (the /wallet page and "Pay from wallet" at checkout).
// Nothing changes on the server: balances stay as they are, and refunds of bookings already paid
// from the wallet still go back to the wallet.
export const WALLET_ENABLED = false;

// Customer sign-in first (docs/customer-otp-login.md): every page of the customer website asks the visitor
// to sign in with mobile number + SMS code, except the pages in lib/login-gate.ts. OFF until the SMS
// provider is live — with no SMS nobody could sign in. Preview the new sign-in page at /login?new=1.
export const CUSTOMER_SIGN_IN_REQUIRED = false;
// How the sign-in page signs visitors in (client's choice, Nov 2026):
//   "mobile" — name + mobile number only, no code (a visitor record, not an account; POST /api/auth/customer/enter)
//   "otp"    — mobile number + one-time code (needs an SMS or WhatsApp OTP provider; lib/sms.ts)
export const SIGN_IN_METHOD: "mobile" | "otp" = "mobile";

