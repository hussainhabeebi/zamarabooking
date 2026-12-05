# WhatsApp Cloud API — direct notifications

ZamraBooking sends WhatsApp messages directly through Meta's **WhatsApp Business Cloud API**
(`graph.facebook.com`), with no Leadvyne / Chatwoot inbox in between. Leadvyne/Chatwoot still works
as before for tenants that use it.

| Message | Where it is sent | Template (Cloud API) |
|---|---|---|
| Fare drop alert (high priority) | `lib/fare-insights.ts` → `sendFareAlerts` (searches + the 4-hourly cron sweep) | `zamra_fare_drop_ml` (Malayalam) |
| Booking confirmed | `queue-consumer.ts` → `handleNotifyBookingConfirmation` | `zamra_booking_confirm_v1` |
| OTP | `queue-consumer.ts` → `handleNotifyOtp` | `zamra_otp` (authentication) |
| Payment received | `lib/whatsapp-automation.ts` (queue, `PAYMENT_CAPTURED`) | `zamra_payment_received` |
| Ticket issued (PNR + ticket numbers) | `handleNotifyBookingConfirmation`, sent instead of the confirmation once ticket numbers exist | `zamra_ticket_issued` |
| Trip reminder (the day before, from 08:00 IST) | hourly cron, `runWhatsAppReminders` | `zamra_trip_reminder` |
| Unfinished booking (1–23 h after an unpaid website booking; opted-in customers only) | hourly cron, `runWhatsAppReminders` | `zamra_booking_reminder` (Marketing) |
| Group fare paid — **staff alert** to the numbers in Admin → Manual fares | `queue-consumer.ts` → `recordOfflinePayment` → `sendGroupBookingAlert` | `zamra_group_booking_alert` |
| Booking received, fare on hold, low wallet, agency enquiries, e-ticket link | `notifyCustomer` / `sendCustomerWhatsApp` | none — plain text |

Every message is written to `whatsapp_logs` (migration `0003_whatsapp_logs.sql`) with its type, template, booking
and Meta's delivery status (sent → delivered → read, or failed, from the webhook). Admin → Analytics →
**Notifications** shows the report. Queue retries never send a message twice: each automated message has a
send-once key.

Code: `apps/api/src/lib/whatsapp-cloud.ts` (client, config, opt-out), `lib/customer-notify.ts`
(`sendCustomerWhatsApp`: Cloud API first, else Chatwoot), `routes/webhooks/whatsapp.ts` (webhook).

## How a message is sent

1. The tenant's settings decide the provider (Admin → Settings → WhatsApp):
   - **WhatsApp Cloud API (Meta, direct)** — the tenant's own token and phone number ID.
   - **Leadvyne / Chatwoot** — unchanged.
   - No WhatsApp settings saved — the platform number from the Worker secrets, if set.
2. When the message has a template and the template is approved, it is sent as that template —
   delivered at any time.
3. When the template is missing or not approved yet (Graph error `132001` etc.), a plain-text message is
   tried. Meta only delivers free text **within 24 hours of the customer's last WhatsApp message**
   (otherwise error `131047`, logged as `[whatsapp-cloud] send failed`). So price alerts need the approved
   template to reach customers reliably.
4. A failed WhatsApp message never fails the booking, search or cron job that sent it.

## Setup (one time)

1. **Meta Business** → WhatsApp Manager: add and verify the business phone number.
2. **Business Settings → Users → System users**: create a system user, add the WhatsApp app and the
   WhatsApp account as assets, and generate a **permanent token** with `whatsapp_business_messaging`
   (and `whatsapp_business_management`).
3. Copy the **Phone number ID** from the app's *WhatsApp → API setup* page (it is not the phone number).
4. Either
   - Admin → Settings → WhatsApp → enable → provider *WhatsApp Cloud API* → paste the token and phone
     number ID → **Save & Test Connection** (shows the verified name and number), or
   - platform-wide Worker secrets:
     ```
     wrangler secret put WHATSAPP_CLOUD_ACCESS_TOKEN
     wrangler secret put WHATSAPP_PHONE_NUMBER_ID
     ```
5. **Webhook** (app → WhatsApp → Configuration):
   - Callback URL: `https://api.zamrabooking.com/webhooks/whatsapp`
   - Verify token: any random string, also saved as `wrangler secret put WHATSAPP_VERIFY_TOKEN`
   - `wrangler secret put WHATSAPP_APP_SECRET` (App settings → Basic → App secret) — events with a wrong
     `X-Hub-Signature-256` are rejected.
   - Subscribe to the **messages** field (delivery statuses and customer replies).
6. Submit the three templates below in WhatsApp Manager and wait for approval. If you use other names
   or languages, enter them in Admin → Settings → WhatsApp → *Approved Meta Templates*.

## Templates to submit

Variables are filled in by the code in this order; keep the order when you edit the wording.

### `zamra_fare_drop_ml` — category **Marketing**, language **Malayalam (ml)**

Header (text): `ZamraBooking Notification`

Body:
```
സന്തോഷവാർത്ത! ✈️

നിങ്ങൾ തിരഞ്ഞെടുത്ത {{1}} ({{2}}) വിമാന ടിക്കറ്റ് നിരക്ക് കുറഞ്ഞിരിക്കുന്നു!

പഴയ നിരക്ക്: {{3}}
നിലവിലെ നിരക്ക്: {{4}}
നിങ്ങൾക്ക് ലാഭം {{5}}

ഇപ്പോൾ തന്നെ ZamraBooking.com വഴി ബുക്ക് ചെയ്യൂ.
```
Sample values: `കാലിക്കറ്റ്–ദുബായ്`, `Sun, 20 Dec`, `₹20,000`, `₹18,500`, `₹1,500`

Footer: `നിരക്ക് അലർട്ട് നിർത്താൻ STOP എന്ന് മറുപടി അയക്കൂ`

Button: **Visit website**, text `Book Now`, URL type *Dynamic*: `https://zamrabooking.com/{{1}}`
(sample `search?origin=CCJ&destination=DXB&departureDate=2026-12-20`). The code passes the search
path, so the button opens a fresh live search for that route and date.

Prices: `{{3}}` is the last price we sent for this alert, else the cheapest fare the customer saw when
they set the alert, else their target price. `{{5}}` = `{{3}}` − `{{4}}`.

### `zamra_booking_confirm_v1` — category **Utility**, language **English (en)**

```
✅ Booking confirmed — {{1}}

PNR: {{2}}
Route: {{3}}
Date: {{4}}
Passengers: {{5}}
Total paid: {{6}}

Your e-ticket has been sent to your email. Safe travels! ✈️
```

### `zamra_otp` — category **Authentication**, language **English (en)**

Use Meta's authentication template with a **Copy code** button. Body variable `{{1}}` and the button
both receive the code.

### `zamra_payment_received` — **Utility**, en
```
💳 Payment received — {{1}}
{{2}} on {{3}}
Booking ref: {{4}}
We're confirming your seats with the airline now. Your e-ticket follows shortly.
```

### `zamra_ticket_issued` — **Utility**, en
```
🎫 Ticket issued — {{1}} on {{2}}
PNR: {{3}}
Ticket no.: {{4}}
Your e-ticket is in your email and under My Trips.
```
Button: *Visit website* `My Trips`, dynamic URL `https://zamrabooking.com/{{1}}` (the code sends `trips`).

### `zamra_trip_reminder` — **Utility**, en
```
🧳 Trip reminder — {{1}} on {{2}} at {{3}}
PNR: {{4}}
Check in online 48–24 h before departure and reach the airport 3 hours early for international flights. Carry your passport / ID and e-ticket.
```

### `zamra_group_booking_alert` — **Utility**, en (staff)
```
👥 Group fare booked — {{1}} on {{2}}
Flight: {{3}}
Travellers: {{4}}
Customer: {{5}}
Paid: {{6}}
Booking: {{7}}
Seats: {{8}}
Issue the ticket and enter the PNR in Admin → Bookings.
```
Sample values: `CCJ → DXB`, `Sun, 20 Dec 2026 04:35`, `IndiGo 6E1401`, `3`, `Faisal K, +919847012345`, `₹18,500`,
`AB12CD34`, `Confirmed`.

### `zamra_booking_reminder` — **Marketing**, en
```
✈️ Your {{1}} booking for {{2}} isn't finished yet.
Fares change quickly — check today's live price and seats.
```
Footer `Reply STOP to stop reminders`. Button *Visit website* `Check price`, dynamic URL
`https://zamrabooking.com/{{1}}` (the code sends a fresh search for the route and date; the live fare is
re-checked before payment).

## Customer consent and opt-out

- The price-alert form on the search page shows: *"By adding your number you agree to get price alerts
  on WhatsApp. Reply STOP anytime to end them."* Only numbers the customer types there (or at checkout)
  are messaged.
- The booking page has an unticked box: *"Send me booking updates, trip reminders and a reminder if I don't
  finish this booking on WhatsApp."* Ticking it stores the number in `bookings.whatsapp_phone`. Only these
  bookings get the unfinished-booking reminder. It is never sent when the same customer (phone or email) has
  since paid for that route and date.
- Booking updates (payment, confirmation, ticket, trip reminder) go to the booking's phone number: the
  customer asked for that booking.
- Reply **STOP** (also `UNSUBSCRIBE`, `നിർത്തുക`) → the number is marked opted out
  (`TENANT_CACHE_KV` key `wa_optout:<digits>`) and gets a confirmation. Price alerts and unfinished-booking
  reminders are then skipped; booking updates and OTPs the customer asked for still go.
- Reply **START**, or create a new price alert with the number → opted in again.

## Staff tools

`/api/whatsapp/send`, `/api/whatsapp/template` and `/api/whatsapp/status` use the Cloud API when it is
configured, otherwise Leadvyne. They are limited to admin-panel users (SUPER_ADMIN, TENANT_ADMIN, STAFF).
