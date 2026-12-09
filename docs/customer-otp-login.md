# Customer sign-in first (name + mobile number; SMS code ready for later)

## Client decision (Nov 2026): name + mobile number, no OTP

The client chose sign-in with **name + mobile number only** (no SMS, no DLT, no cost):
`SIGN_IN_METHOD = "mobile"` in `apps/web/app/lib/features.ts`.

- The sign-in page asks name + mobile number → **Continue** → the flight search (or the page they wanted).
- `POST /api/auth/customer/enter` `{ name, phone }` saves the visitor in `site_entries` (D1 migration
  `0005_site_entries.sql`; one row per number: latest name, times, first / last sign-in). 20 per IP per hour.
- **It is not an account and gives no access to customer data.** The number is not verified, so My Trips,
  saved travellers, wallet and checkout keep their own checks (email sign-in, e-ticket / booking links).
  An `zb_entry` cookie (30 days) lets the visitor through the sign-in gate; name and number are remembered
  on the device and the number is pre-filled at checkout.
- Admin → Analytics → **Sign-ins**: people, new in period, total sign-ins, list with name / mobile / times /
  first and last sign-in, CSV (names and numbers masked for staff without Bookings access).
- "Have an account? Sign in with email" stays for existing accounts.

The OTP flow below is built and kept for later (e.g. WhatsApp OTP once Meta is set up):
set `SIGN_IN_METHOD = "otp"`.

## Sign-in only where needed (9 Dec 2026)

The home page is the booking portal again: home, flight search, results, group fares, hotels, visa and the
other public pages open without sign-in. The sign-in page (mobile number + WhatsApp code) appears only for
**booking a flight** (`/book`), **Account** (the menu's Account link) and **Wallet**, and keeps the page in `?next=`.
The list is `SIGN_IN_PREFIXES` in `apps/web/app/lib/login-gate.ts`. The sign-in page links back to the flight search.

## Google One Tap + WhatsApp code (9 Dec 2026)

- **Google One Tap** (`apps/web/app/components/GoogleOneTap.tsx`, on every page except sign-in, `/book`, checkout,
  payment and admin): a visitor who is not signed in sees Google's "Continue as …" box 1.5 s after arriving
  (once per browser visit). One tap signs them in; later visits sign in automatically (`auto_select`). After
  "Sign out" the box still shows but does not sign in by itself until they tap it.
- **Sign-in page:** "Continue with Google" above the mobile number + WhatsApp code (`login/GoogleButton.tsx`).
- Google sessions now last **365 days**, the same as the WhatsApp code (`CUSTOMER_SESSION_DAYS`, `lib/customer-session.ts`).
- Everything Google stays hidden until the API has `GOOGLE_CLIENT_ID` (check: `GET /api/auth/social/providers`).
  Setup: Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application), Authorized
  JavaScript origins `https://zamrabooking.com` and `https://www.zamrabooking.com`; then
  `wrangler secret put GOOGLE_CLIENT_ID` on the API Worker. No client secret is needed.
- **WhatsApp / API bookings are unchanged:** hand-off links `/book?session=<token>` from
  `POST /api/integrations/checkout-sessions`, `/checkout/<token>` links and `/pay` links open without sign-in,
  and no Google box is shown on them (`isBookingHandoff` in `login-gate.ts`, tested in `test/login-gate.test.cjs`).

## WhatsApp codes and staying signed in (Dec 2026)

- **Code by WhatsApp:** `POST /api/auth/customer/otp/request` sends the code by SMS when an SMS provider is set up
  (`lib/sms.ts`), otherwise by **WhatsApp** when Admin → Settings → WhatsApp has the Cloud API connected
  (`lib/otp-whatsapp.ts`, authentication template **`zamra_otp`**, copy-code button). The answer says
  `channel: "sms" | "whatsapp"` and the sign-in page says where the code went. The code is never logged.
  Without either, the request answers 503 as before.
- **Stay signed in:** website customer sessions (code, email, sign-up, password reset) last **365 days**
  (`CUSTOMER_SESSION_DAYS`, cookie `zamra_token` uses the API's `expiresIn`). Up to **5 devices** stay signed in at
  once (`lib/customer-session.ts`); a 6th sign-in drops the oldest. "Sign out" (API logout) ends only that device;
  a password reset or an admin deactivating the account ends all.
- **Test before switching on:** `/login?new=1&otp=1` shows the code sign-in while the site still uses
  `SIGN_IN_METHOD = "mobile"`.
- **Switch on:** `SIGN_IN_METHOD = "otp"` and `CUSTOMER_SIGN_IN_REQUIRED = true` in `apps/web/app/lib/features.ts`
  (separate PR, after the API release and a successful test).

---

# Mobile number + SMS code (kept for later)

Client requirement (Nov 2026): the customer website opens on a sign-in page; customers sign in with
name + mobile number and a one-time code by SMS; details are remembered; no header on the sign-in page.

**Status:** built, not used (`SIGN_IN_METHOD = "mobile"`). Needs an SMS (or WhatsApp) OTP provider.

## What the customer sees

1. Any page of zamrabooking.com without a session → `/login` (the page they wanted is kept in `?next=`).
2. Colourful sign-in page: logo, headline, feature tiles (Search flights, My Trips, Group fares, Fare
   alerts, Baggage check, WhatsApp help), no site header. A tile asks them to sign in, then opens that page.
3. Name (first time on the device only) + mobile number (country code: India and Gulf countries) → **Send OTP**.
4. 6-digit code by SMS → **Verify & continue** → signed in for **30 days** on that device.
5. Next time on the same device: number pre-filled, name not asked ("Welcome back, …").
6. Checkout: mobile number (and email, if the account has one) pre-filled. The email typed at checkout is
   saved to the account if it has none.
7. "Have an email account? Sign in with email" keeps the old email + password sign-in for existing accounts.

Pages that stay open without sign-in (`apps/web/app/lib/login-gate.ts`): sign-in / password reset, legal
pages (privacy, terms, refund, shipping, contact, about), payment returns and `/pay` links, `/checkout`
links, `/trips` (guest "find my booking"), and site files (service worker, manifest, icons, images).

## API

| Endpoint | |
|---|---|
| `POST /api/auth/customer/otp/request` `{ phone }` | Sends the code. 30 s between codes, 5 per number per hour, 30 per IP per hour. |
| `POST /api/auth/customer/otp/verify` `{ phone, code, name? }` | Signs in (30-day customer token) or creates the customer account (name required). 5 wrong tries cancel the code; codes are single-use and stored only as a hash (10 minutes). Agent / staff numbers are refused. |
| `PUT /api/profile/account/email` `{ email }` | Saves the checkout email on an account without one (never replaces an email). |

Numbers are stored in E.164 (`+919846606766`); 10-digit, `0…` and `91…` Indian numbers are recognised,
also on accounts saved before.

SMS: `apps/api/src/lib/sms.ts`. Until a provider is added there, the request answers **503** ("isn't
available yet") in production. `SMS_PROVIDER=test` works outside production only (tests).
The SMS text (`otpMessage`) must match the DLT-approved template word for word:
`{code} is your ZamraBooking login code. Valid for 10 minutes. Do not share it with anyone.`

## Switching it on (separate approval)

1. Client: SMS provider account + DLT registration (entity ID, sender ID e.g. `ZAMRAB`, the template above).
2. Add the provider in `lib/sms.ts`; its keys as Worker secrets; set `SMS_PROVIDER`. Release the API.
3. Test on the live API with a real phone at `/login?new=1` (the new page can be previewed while the switch is off).
4. Set `CUSTOMER_SIGN_IN_REQUIRED = true` in `apps/web/app/lib/features.ts` and merge (website deploys).

To switch off: set it back to `false` and merge. Accounts created stay; nothing else changes.

## Notes

- One active session per customer (as before): signing in on a second device ends the first; that page then
  returns to sign-in.
- With sign-in required, Google cannot index the search pages, and ad visitors meet the sign-in page first.
