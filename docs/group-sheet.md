# Group fares sheet

This covers the client's Google Sheet of group fares ("Zamra Live Rates"). Zamra:

- checks every row's flight number and timings against the airline schedule;
- fills in what is missing, in **red text**;
- never changes typed data without staff approval;
- imports the rows as **group fares** on the website.

Code: `apps/api/src/lib/group-sheet.ts`, `lib/google-sheets.ts`, `lib/flight-schedule.ts`; Admin → Manual fares → **Group fares sheet**. Database: migration `0009_group_sheet.sql`.

## Set-up (once)

1. **Google service account.**
   1. In Google Cloud, create a project.
   2. Enable the **Google Sheets API**.
   3. Create a service account.
   4. Add a **JSON key** to the service account and download it.
   5. In Cloudflare → Workers → `zamra-api` → Settings → Variables and Secrets, add a **Secret** named `GOOGLE_SERVICE_ACCOUNT_JSON` whose value is the whole JSON file.
   6. Share the sheet with the service account's email (`…@….iam.gserviceaccount.com`) as **Editor**. The sheet's owner must do this.
2. **Airline schedule API.** Subscribe to AeroDataBox on RapidAPI, then add a **Secret** named `AERODATABOX_API_KEY` (optionally also `AERODATABOX_HOST`; the default is `aerodatabox.p.rapidapi.com`).
3. **Admin → Manual fares → Group fares sheet → Settings.**
   1. Paste the link of the tab, including `gid=`.
   2. Tick **Read the sheet every 15 minutes**, then Save.
   3. Click **Sync sheet now**.
   4. Group fares only show on the website while **Group fares on the website** is On.

The settings panel shows the service account's email, and whether each key is set.

## Sheet columns

Columns are found by their header name; their order doesn't matter.

| Header | Use |
|---|---|
| Sector (From → To) | `CCJ → JED` (`->`, `-`, `/` or `to` also work) |
| Airline | The airline code goes in brackets: `SAUDI AIRLINES (SV)`, or just `SV`. Known airlines are shown under their own spelling (SV → Saudia, 6E → IndiGo, IX → Air India Express…); other names in capitals are shown in title case |
| Flight Number | `SV 713`. If it's empty, it is filled from the schedule |
| Departure Date | `2026-12-06`, `06/12/2026`, `6-Dec-2026` or `Dec 6, 2026` |
| Departure Time / Arrival Time | `09:55`, local times. If empty, filled from the schedule |
| Group Fare Price | Per adult |
| Child Fare / Infant Fare (optional) | Used when present. With no Child Fare value, **a child pays the adult fare** (a child price set earlier is cleared on the next sync). With no Infant Fare, the **Infant fare** setting applies: Free, a fixed amount, or a % of the adult fare |
| Currency | INR when empty |
| Available Seats | See Seats |
| Booking Deadline | A date, or a date and time. The sale ends then (India time; end of the day when there's no time) |
| Baggage Allowance | `30 kg check-in + 7 kg cabin` |
| **Zamra ID** | Added by Zamra after the last column. **Don't edit or delete it.** It keeps each row tied to its group fare and bookings when rows are sorted or moved |

## Flight check (hourly)

For each upcoming row (up to 330 days ahead), Zamra finds the scheduled flight. It looks it up by flight number if there is one. If not, it takes that airline's departure from the origin to the destination on that date that is closest to the typed departure time (within 3 hours).

| In the sheet | What Zamra does |
|---|---|
| Empty flight number, departure or arrival | Writes the schedule's value in **red** |
| A value Zamra filled before (still unchanged) | Updates it if the schedule changed, in red |
| A **typed** value that differs from the schedule | Leaves the sheet as it is and lists the row under **Flight checks** in Admin |
| Matches the schedule | Nothing |

Flight checks:

- **Accept** writes the schedule's values into the sheet in red and updates the group fare.
- **Keep mine** leaves the sheet as it is. Those exact values aren't flagged again; if someone changes them, the row is checked again.

Each row is looked up once, then again only when its flight number or times change, or after 7 days. At most 40 lookups run per hour. Every decision is written to the audit log.

## Import as group fares

- Every upcoming row that has a flight number, both times and a price becomes a group fare (source `GROUP_SHEET`).
- New rows are **not published** unless **Publish new rows straight away** is ticked. Staff check them and tick Published.
- **Publish many at once:** tick fares in the table, or **Select all group fares shown** after filtering (Source: Group fares sheet, dates, route), then **Publish selected** or **Unpublish selected**. Only group fares are changed, and one audit entry records the fares.
- **From the sheet on every sync:** price, currency, flight, times, baggage and the booking deadline.
- **Set in Admin and kept:** Published, title, description, min / max travellers and refundable.
- **Child fare:** the sheet's Child Fare value, else the adult fare. Columns the system doesn't read (e.g. Cabin Class, Fare Type, Status) can be deleted.
- **Infant fare:** from the sheet's Infant Fare column, else the Infant fare setting. It is not edited per fare.
- Rows deleted from the sheet, departed, or no longer readable are **deactivated**, never deleted. Bookings keep their fare.
- **Infant fare**: a value in the row's optional "Infant Fare" column first; if empty, the airline's fixed ₹ price from Settings → Infant fare per airline (one line per airline, e.g. `IX 7900`, ₹ fares only); else the general infant setting.
- **Publish column** (optional, header "Publish"): `Yes` puts the fare on the website and `No` takes it off on each sync, overruling Admin's Publish selected. Empty = Admin decides. Anything else is reported and the row is left out. Each change by the sheet is in the audit log (GROUP_FARES_PUBLISHED_BY_SHEET).
- **Accept all / Keep mine for all**: when the same flight has exactly the same difference on several dates, one click decides all of them (rows whose route, date or airline changed are skipped).
- Rows that can't be read are listed under "Rows not on the website / problems", with the reason.
- Rows without a flight number or times wait for the flight check (up to 40 rows an hour in total,
  shared by the 15-minute syncs, Sync sheet now and the sheet's button; soonest dates first). A row the airline schedule doesn't have (or with several flights that day and no time
  typed) stays off the website until the flight number is typed. When the schedule API refuses
  (plan limit, key), the check pauses until the next hour.
- If a Zamra ID ends up on a row with another route, date or airline (rows sorted or pasted over
  without the ID column), Zamra moves the ID back to the matching row, or gives the row a new ID.
  A fare is never changed to a different flight; a row whose route, date or airline is edited
  becomes a new fare and the old one comes off the website (bookings keep their copy).

## Seats

- **When "Available Seats" changes in the sheet** (including the first import): seats for sale = the sheet's number minus seats customers are paying for right now.
- **Between changes:** Zamra's own count goes down as customers book. This assumes the sheet's owner updates "Available Seats" after Zamra's bookings (staff get a WhatsApp alert for every paid group booking).
- **When "Available Seats" is empty:** the fare gets the "Seats when Available Seats is empty" setting. The default is 0, meaning the fare is listed but can't be booked until seats are entered.

## Release

- Run **Release - API + Admin from main** with `allowed_migrations=0009_group_sheet.sql` (new tables only).
- Rollback: redeploy the previous API / Admin versions. Imported group fares stay; deactivate or unpublish them in Admin if needed. The tables can stay.

## When the website follows the sheet

- **Every 15 minutes** automatically (at :11, :26, :41 and :56 past the hour) while the sheet is switched on.
- **Sync sheet now** in Admin: straight away.
- **ZamraBooking → Update website now** inside the Google Sheet: straight away, and the result shows
  in the sheet ("Website updated: 31 group fares on the website, 2 published…").
  - Set up: Admin → Manual fares → Group fares sheet → Settings → **Make the script**. Paste it in the
    sheet (Extensions → Apps Script), Save, reload the sheet; the first click asks Google for permission.
  - The script calls `POST /api/group-fares/sheet-sync` with a private key. Only the key's SHA-256 is
    stored; **Make a new script** replaces the key (the old script stops), **Switch the button off**
    removes it. Each use is audited (`GROUP_SHEET_SYNCED_FROM_SHEET`).
  - Clicks within a minute of the last sync show that sync's result instead of reading the sheet again.

## Related: AKBAR SPLR FARES sheet

A separate, view-only sheet of Akbar special (AKB-SPCL) fares seen in customer searches: see
[akbar-special-sheet.md](akbar-special-sheet.md). It uses the same service account but never the group fares tab.
