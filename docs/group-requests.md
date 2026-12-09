# Group requests (sheet group fares booked on request)

Group fares that come from the Excel sheet (`source = GROUP_SHEET`) are **not paid online**.
Staff confirm them on WhatsApp and collect payment directly.

## Customer flow

1. On the website the customer clicks **BOOK GROUP FARE** and lands on `/book`.
2. `/book` calls `POST /api/group-fares/:id/request` straight away. This saves a request
   record (status `NEW`, shown in Admin as "Opened (not submitted)") with:
   - customer (user ID / ZB number, name, WhatsApp, email when signed in)
   - sector, travel date, airline, flight number, departure/arrival time
   - checked and cabin baggage
   - travellers and total fare
   Opening the same fare again reuses the same open record; no duplicate is created.
3. Instead of the passenger form and payment, the Traveller details section shows the
   English and Malayalam message with the WhatsApp number **+91 98466 06758** and a
   **REQUEST FOR BOOKING** button (name + WhatsApp prefilled).
4. Clicking **REQUEST FOR BOOKING** calls `POST /api/group-fares/requests/:id/submit`:
   - the same record changes to `SUBMITTED` (no new record),
   - one WhatsApp alert with all customer and flight details goes to the staff numbers in
     Admin → Manual fares → *Group alert phones* (contains +91 98466 06758),
   - clicking again does not send a second alert.
5. Checkout (`POST /api/book`) refuses sheet group fares with `GROUP_FARE_REQUEST_ONLY`
   before any seat hold, booking or payment.

Fares that are not from the sheet keep the normal checkout.

## Admin

Admin → **Manual fares → Group requests** tab:

- Status chips: *To handle* (Submitted, Contacted, Follow-up), each status (including Opened = clicked but not submitted), All.
- Search by name, phone, email, route, flight, GR number or ZB number; date filters.
- Open a request to see customer and flight details, WhatsApp / Call / Email buttons,
  change status, set a follow-up date and add notes (Note / Call / WhatsApp). Every change
  is kept in the request history and audited as `GROUP_REQUEST_UPDATED`.

Statuses: Opened (not submitted) · Submitted · Contacted · Follow-up ·
Confirmed (payment received) · Ticketed · Not interested · Cancelled.

## WhatsApp template

Template key `group_request_alert`, default name `zamra_group_request_alert` (Utility, en),
8 body parameters:

```
New group booking request {{8}}
Route: {{1}}
Date: {{2}}
Flight: {{3}}
Travellers: {{4}}
Customer: {{5}}
Fare: {{6}}
Baggage: {{7}}
Please contact the customer on WhatsApp.
```

Until Meta approves the template, the alert only reaches a staff number that messaged the
business number in the last 24 hours (plain-text fallback).

## Database

Migration `0010_group_requests.sql` (create-only): tables `group_requests` and
`group_request_notes`. Rolling back the code leaves these tables unused and harmless.
