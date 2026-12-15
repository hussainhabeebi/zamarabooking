# AKBAR SPLR FARES sheet (Akbar special fares, view-only)

A separate Google Sheet that lists Akbar Travels' special fares (fare type **AKB-SPCL**, the "Akbar
groups" shown with "Spcl" on the website). It is only for viewing: Zamra writes it, nobody types in it.

## Where the fares come from

- Every live customer search on the website that returns AKB-SPCL fares records them
  (`apps/api/src/lib/akbar-special-sheet.ts`, called after the answer from `routes/search.ts`).
- **No extra Akbar searches.** Only routes and dates that customers searched appear.
- Only plain one-way economy searches for adults are used, so the price per adult is exact
  (searches with children / infants, round trips and other cabins are skipped, like the price calendar).
- One row per flight and travel date. The latest price seen is kept (per adult, **with our markup**,
  the same price the website shows). Several special options on one flight: the cheapest.
- Stored in the D1 table `akbar_special_fares` (migration `0012_akbar_special_fares.sql`, create-only).

## The sheet

Every 15 minutes (the group-sheet cron `11,26,56` plus the hourly `41`) and on **Write sheet now**,
Zamra **replaces the whole tab** with:

Sector · Airline · Flight Number · Departure Date · Departure Time · Arrival Time · Stops ·
Fare (per adult) · Currency · Baggage · Seats Left · Last Seen (IST)

- Sorted by date, sector and departure time. Header row bold and frozen.
- Past dates are left out. Fares not seen in a search for **3 days** are left out (Akbar may have sold
  them out). Rows are deleted 2 days after their travel date.
- Safety: Zamra writes only to an empty tab, a tab it wrote before, or one whose first column is
  "Sector". A tab with other data is refused unless an admin presses **Write sheet now** and confirms.
- The group fares tab can't be used (Admin refuses it).

## Setup (Admin → Manual fares → AKBAR SPLR FARES sheet → Settings)

1. Make a Google Sheet (or convert the client's Excel file: File → Save as Google Sheets).
2. Share it as **Editor** with the service account email shown in Admin (same one as the group sheet).
3. Paste the link of the tab (with its `gid`), tick **Update the sheet every 15 minutes**, Save.
4. Press **Write sheet now** to fill it straight away.

Admin API (`routes/admin/flight-sources.ts`): `GET /api/admin/flight-sources/akbar-special-sheet`,
`PUT …/akbar-special-sheet` `{enabled, sheetUrl}` (full admins, audited), `POST …/akbar-special-sheet/sync`
`{force?}` (force: full admins). Settings live in KV `admin_settings:<tenant>:akbar_special_sheet`.

Nothing here changes bookings, payments, cancellations, the group fares sheet or website prices.

## Rollback

Redeploy the previous API / Admin versions. The `akbar_special_fares` table can stay (nothing else
reads it). Turning the setting off stops the sheet updates without a deploy.
