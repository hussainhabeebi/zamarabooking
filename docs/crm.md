# Customers & leads (Admin)

Client requirements of 4 Dec 2026: unique customer IDs, customer profiles, search tracking per customer,
lead management (CRM), automation rules, staff roles and an activity log, in a simpler admin layout.

## Admin layout

The menu is grouped, most-used first: **Daily work** (Today, Leads, Customers, Bookings, Cancellations,
Support, Visa), **Reports**, **Agents**, **Fares & suppliers**, **Set-up** (Users & staff, Activity log,
Settings…). **Today** (the first page) shows leads to work on (follow-ups due, Hot, mine, unassigned),
today's website numbers (visitors, new customers, searches, bookings, paid, revenue, fare alerts), the
latest bookings and shortcuts. Staff only see the pages of their sections.

## Customer ID

Every customer account gets a permanent number shown as **ZB10001**, ZB10002… in sign-up order
(`customer_numbers`). Existing customers were numbered by the migration, oldest first. New accounts are
numbered within the hour (cron) or when Admin → Customers is opened. A number never changes or gets reused.
Duplicate accounts are prevented by the verified mobile number (one account per mobile number per tenant).

## Customer profile (Admin → Customers → a customer)

Details and verification, sign-up method, registration and last sign-in, preferences (WhatsApp agreement,
currency, language), lead status and follow-up history, routes searched most, every search (route, date,
passengers, lowest fare shown with its airline and flight number, how many times, booked or not), sign-in
history (when, how, device type, country), bookings (airline, flight number, passenger,
amount, PNR, status, paid or not), enquiries (support and visa), WhatsApp and email messages sent.

## Bookings (Admin → Bookings)

Search by booking ID, PNR, ZB customer ID, mobile, email or passenger name; filter by status, paid / not
paid, from / to airport and travel dates. Columns: booking ID, customer ID, passenger, route, airline and
flight number, travel date, amount, payment status, booking status, PNR. 50 per page.

## Fare drops

Admin → Analytics → Fare alerts shows, for each alert: customer (ZB ID), previous fare (when the alert was
set), current fare, difference, messages sent and the latest WhatsApp status. The customer profile has a
**Fare alerts** tab with the same numbers. "Current fare" is the latest lowest fare per adult seen for the
same route, travel date and currency (customer searches and the 4-hourly re-check, `fare_history`). It is
not matched by airline, flight, baggage or fare conditions; that would need extra Akbar searches.

## Customer filters (Admin → Customers)

Booked before · Searched, never booked · Several searches, no booking · Keeps checking the same fare
(same route + date 3+ times) · From / interested in an airport (searched or booked).

## Leads (Admin → Leads)

Statuses: New lead, Interested, Hot lead, Follow-up required, Price negotiation, Booked, Not interested,
Lost lead. Staff can call, WhatsApp or email from the lead (each is recorded), change status, assign, set the
next follow-up, and add notes. Every change is kept in the lead's history and in the activity log.
Leads can also be added by hand (ZB number, or name + mobile for walk-ins and phone enquiries).
**Staff report**: leads, open, booked, lost, contacts and conversion per staff member (30 days).

## Automation rules (Admin → Leads → Automation rules, full admins)

They run every hour (`lib/crm.ts`, cron `41 * * * *`) and only read searches / bookings and write the CRM
tables. They never send messages to customers and never change bookings or payments.

| Rule | Default | What happens |
|---|---|---|
| A Repeated searches | same route + date 5× in 7 days, no paid booking | Hot lead |
| B No booking | searched with results, no paid booking 24 h later | New lead, follow-up due now |
| C Fare drop | — | the existing fare alerts (unchanged) |
| D Booking | always | paid booking → Booked, follow-up cleared |
| E Assignment | on | open leads go to the active staff member with the "Customers & leads" section who has the fewest open leads |

A closed lead (booked, not interested, lost) reopens when the customer searches again later.
Only **signed-in** customers' searches are used, and only while **search tracking** is on (Analytics).

## Staff roles

Users & staff has role buttons that tick the right sections: Sales manager (Customers & leads, Analytics,
Support), Booking staff (Bookings, Support, Visa), Marketing staff (Analytics), Accounts staff (Finance,
Wallet recharges, Customer wallets). Super admin = "Admin — full access". Customer names / mobiles are only
shown to full admins and to staff with Customers & leads (or Bookings + Analytics, as before).

## Activity log (Set-up → Activity log, full admins)

The audit log: who created or changed leads, bookings, staff, settings, wallets and agent records, and when.

## Release

Database: `packages/db/drizzle/d1/0007_customers_crm.sql` (new tables only, plus numbering existing
customers). API + Admin through **Release - API + Admin from main** with `allowed_migrations=0007_customers_crm.sql`.
Rollback: redeploy the previous API / Admin versions; the three new tables can stay (nothing else reads them).

## Sign-in history and search flights (migration 0008)

- `customer_sign_ins`: one row each time a customer signs in on the website: method (`otp` mobile code,
  `password`, `register` new account, `password_reset`, `social:<provider>`), device type (mobile / tablet /
  desktop) and country (Cloudflare). No IP address or browser details. Recorded from this release onwards;
  earlier sign-ins are not known. Writing it never stops a sign-in.
- `search_event_flights`: for each search record, the airline, flight number, departure time and stops of the
  cheapest fare shown (the same fare as "lowest fare shown"). A repeat of the same search that day replaces it
  with the latest answer. Only searches recorded while search tracking is on (Admin → Analytics). Deleted with
  its search record after 13 months.
- Release: `allowed_migrations=0008_signin_history_search_flights.sql`. Rollback: redeploy the previous API /
  Admin versions; the two tables can stay (nothing else reads them).

## Not in this release

- Automatic WhatsApp messages to Hot leads (needs an approved marketing template and the customer's agreement).
- Fare-drop matching by airline / flight / baggage / fare conditions (needs extra Akbar searches; to be agreed with Akbar).
- Separate "Sales manager / Booking staff…" role names in the database: roles are section presets.
