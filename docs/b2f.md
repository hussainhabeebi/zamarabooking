# ZAMRA B2F — freelancer training & ticketing platform

ZAMRA B2F (by ZAMRA TRAVELS) is where people learn flight ticketing and run a freelance ticketing
business: training, ticketing support from the ZAMRA desk, customer/booking management and
business-growth material. It lives at **b2f.zamrabooking.com** (`apps/b2f`, Worker `zamra-b2f`) — the
subdomain is its only address.

Freelancers have their **own login** (mobile / email / Freelancer ID + password). It is separate
from website customers, agents (portal) and admin users: a freelancer token opens only `/api/b2f/*`.

## Website (public pages)

| Page | What it shows |
| --- | --- |
| `/` | Home / about ZAMRA B2F, how it works, courses, star ranking, booking modes |
| `/about` | About ZAMRA B2F (text from Settings) |
| `/courses`, `/courses/<slug>` | Published courses with fee, duration, what you learn, class list |
| `/portal` | The zamrabooking.com booking portal: Mode 1 vs Mode 2 |
| `/contact` | Contact form (saved as an enquiry, staff alerted), WhatsApp / phone / email |
| `/register`, `/login`, `/forgot-password` | Registration gives a unique Freelancer ID (`ZB2F1001`, …) at once |

## Freelancer dashboard (`/app`, sign-in required)

My Dashboard · My Profile (ID card, edit, password) · My Freelancer ID · My Courses (enrol, pay, classes,
recordings, assignments) · Study Materials · Daily Fare Posters & Marketing Posters (download, share to
WhatsApp) · Booking Requests (new / open / detail with quote approval) · Booking History · Customers
(name, mobile, email, from/to, travel date, passengers, booking status, follow-up status & date) ·
Star Ranking · Notifications. Works on mobile (bottom bar) and laptop (sidebar).

### Course payment (manual)
1. The freelancer enrols, pays by UPI / bank (instructions and UPI ID from Settings).
2. They enter the **Transaction ID** and upload the **screenshot** (JPG/PNG/WEBP/PDF, 5 MB).
3. Staff verify it in Admin → Payment verification → Approve / Reject (reason required).
4. On approval the course opens and the freelancer is told (website + WhatsApp + email).
Free courses (fee 0) open at once. Staff can also grant a course from the freelancer's page.

### Wallet (UPI QR top-up, no convenience fee)
1. **My Wallet** (`/app/wallet`): the freelancer enters an amount and gets a UPI QR for the **UPI ID in
   Settings**, with the amount and the note "Wallet top-up ZB2F1001" filled in. Any UPI app pays straight
   into the ZAMRA bank account, so no gateway or convenience fee applies.
2. They enter the **UTR** and upload the **screenshot**. Each UTR can be used once (also across course payments).
3. Staff check it against the bank statement in Admin → ZAMRA B2F → **B2F wallet & top-ups** → Approve (the
   amount can be corrected to what reached the bank) or Reject (reason required). Approval credits the wallet once.
4. **Fare quotes are paid from the wallet** (Settings → "Freelancers pay approved fare quotes from their
   wallet", on by default; INR quotes): "Approve & pay" takes the fare from the balance. With too little balance
   the quote stays open and the freelancer is asked to top up the difference.
5. A paid fare can't be re-quoted, and the freelancer can't cancel it alone. Staff mark it Cancelled or Not
   possible, then **Refund to wallet** on the request (once; up to the amount paid, with a reason for any deduction).
6. Staff can **adjust** a balance (+ or −, never below zero) with a reason the freelancer sees.

The balance changes only by one conditional `UPDATE … RETURNING` (`apps/api/src/lib/b2f-wallet.ts`), so it never
goes below zero; every change is in the ledger (`b2f_wallet_txns`, migration `0013_b2f_wallet.sql`).

### Booking modes
- **Mode 1 — central booking**: the freelancer sends customer + journey + passengers → ZAMRA quotes the
  fare → the freelancer approves → ZAMRA tickets and enters the PNR / ticket numbers. Statuses:
  Submitted → Checking fares → Fare quoted → Approved → Ticketed (or Cancelled / Not possible).
- **Mode 2 — direct portal access**: a freelancer at or above the level set in Settings (default 2 Star)
  applies; staff approve on the freelancer's page; the dashboard then shows the booking-portal link.
  Create their portal login under **Agents** so they can book directly.

### Star ranking
Starter, 1 Star (40+), 2 Star (55+), 3 Star (70+), 4 Star (85+) on the average of five scores (0–100):
Training completion, Ticketing knowledge, Booking accuracy, Customer service, Business performance.
Admin → Freelancers → "Suggest rankings" measures four of them from the data (classes completed,
assignment marks, ticketed vs cancelled/rejected, tickets in the last 90 days); customer service is set by
staff. Staff decide the level; every change is kept in the rank history and the freelancer is told.

## Admin (admin.zamrabooking.com → "ZAMRA B2F")

| Admin page | Spec section |
| --- | --- |
| B2F dashboard | Dashboard |
| Freelancers & ranking | Freelancer / Registration management, Star ranking, Mode 2 approval, mentor, notes, password reset |
| Courses & classes | Course / Class management, assignments + marking, study materials (per course and general) |
| Payment verification | Payment verification |
| B2F wallet & top-ups | UPI top-up verification, balances, statements, adjustments (refunds are on the booking request) |
| B2F booking requests | Ticketing / Booking management (quote, PNR, ticket no., timeline, messages) |
| B2F customers | Customer management (every freelancer's customers, read-only) |
| Posters & marketing | Daily fare posters, marketing materials (optional WhatsApp to all) |
| Mentors | Mentor management |
| B2F notifications | Broadcast to all / a star level / a course / one freelancer; website + WhatsApp + email |
| B2F reports | Performance per freelancer (CSV), totals, 12-month trend |
| B2F website & enquiries | Website settings, payment instructions, Mode 2 rules, staff alerts; Contact Us enquiries |

Staff management: Users & staff → section **"ZAMRA B2F"** (preset "B2F coordinator"). Only admins can
save B2F website settings.

## Automation

Sent from the hourly cron (`runB2fAutomation`, apps/api/src/lib/b2f.ts) and on events:

| When | To | Channels |
| --- | --- | --- |
| Registration (Freelancer ID) / approval | freelancer | website, WhatsApp, email |
| New registration, payment, booking request, Mode 2 application, contact enquiry | staff (Settings → staff numbers / email) | WhatsApp, email |
| Payment approved / rejected → course access | freelancer | website, WhatsApp, email |
| New class scheduled; reminder ~24 h and ~2 h before a live class | course students | website, WhatsApp |
| Assignment due within 24 h (not yet submitted); assignment marked | students | website, WhatsApp |
| Booking request quoted / ticketed / cancelled / message | freelancer | website, WhatsApp (+ email for quote & ticket) |
| Quote not approved after 24 h | freelancer | website, WhatsApp |
| Customer follow-up date (9 am IST) | freelancer | website, WhatsApp |
| Weekly performance report (Monday, can be turned off) | every active freelancer | website, WhatsApp |
| Star level change, Mode 2 decision, new fare/marketing poster | freelancer(s) | website, WhatsApp |

WhatsApp uses the same WhatsApp Business (Cloud API / Chatwoot) setup as customer messages
(docs/whatsapp-cloud-api.md); email uses the configured mail sender. Every message is de-duplicated, so a
cron retry never sends twice.

## Data

D1 migration `packages/db/drizzle/d1/0011_b2f.sql` adds 16 `b2f_*` tables (freelancers, mentors, courses,
classes, materials, assignments, submissions, enrollments, payments, posters, customers,
booking_requests, booking_events, notifications, rank_history, enquiries). Files (payment screenshots,
materials, posters) are in the documents R2 bucket under `b2f/`. Settings are in KV
(`b2f_settings:<tenantId>`). Poster images are public (`/api/b2f/public/posters/<id>/image`) so they can
be shared; everything else needs a freelancer or admin token.

## Going live

1. Merge to `main`.
2. Actions → **Release - API + Admin** → mode `deploy`, allowed_migrations `0011_b2f.sql`.
3. Actions → **ZAMRA B2F website checks and deployment** → Run workflow (from `main`). This creates the
   `zamra-b2f` Worker on the custom domain `b2f.zamrabooking.com`.
   (Locally: `pnpm deploy:b2f` with `NEXT_PUBLIC_API_URL=https://api.zamrabooking.com`.)
4. Admin → ZAMRA B2F → **B2F website & enquiries**: WhatsApp / phone / email, about text, UPI ID and
   payment instructions, staff WhatsApp numbers and email, whether new registrations need approval.
5. Add mentors, then courses (publish them), classes and materials.

### Domain
The site is served only on `https://b2f.zamrabooking.com` (`apps/b2f/wrangler.jsonc`); the deploy
workflow refuses any other host.

## Local development

```bash
pnpm db:migrate:local
pnpm --filter @zamrabooking/api dev        # API on :4000 (needs apps/api/.dev.vars with JWT_SECRET)
NEXT_PUBLIC_API_URL=http://localhost:4000 pnpm --filter @zamrabooking/b2f dev   # site on :3003
```
