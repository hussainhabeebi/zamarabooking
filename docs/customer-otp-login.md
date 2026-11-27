# Customer sign-in first (mobile number + SMS code)

Client requirement (Nov 2026): the customer website opens on a sign-in page; customers sign in with
name + mobile number and a one-time code by SMS; details are remembered; no header on the sign-in page.

**Status:** built, **OFF**. It goes live only when the SMS provider is set up (MSG91 / 2Factor / … plus
DLT registration), because with sign-in required and no SMS nobody could sign in.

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
