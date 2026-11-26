# Fare history

The requirement: "Fare History Database" (requirements section 2), e.g. Calicut → Dubai, 20 Dec:
19 Nov ₹20,000 · 20 Nov ₹19,500 · 21 Nov ₹19,000 · 22 Nov ₹18,500.

## What is stored

Table `fare_history` (D1 migration `0004_fare_history.sql`), one row per **route + travel date + currency + India day**:

| Column | Meaning |
|---|---|
| `min_price` | Lowest fare per adult seen that day (with our markup, as on the results page) |
| `last_price` | The latest fare seen that day |
| `samples` | How many searches saw it that day |

Same rules as the price calendar: one-way, economy, regular fares only; the fares' own currency.

## Where it comes from

- Every live customer search (`routes/search.ts`).
- The fare-alert re-check every 4 hours (`lib/fare-alert-sweep.ts`).

**No extra supplier searches** are made for it, so Akbar's look-to-book ratio is not affected. A failure
to write history never affects the search, the price calendar or the alerts.

## Where it shows

Admin → Analytics → **Fare alerts** → **Price history**: the routes and travel dates seen in the period;
pick one to see the lowest fare per day, the change from the day before (▼ green / ▲ red), first / latest /
lowest / highest, and a CSV export.

API: `GET /api/admin/analytics/fare-history?origin&destination&date&currency` (+ `format=csv`) and
`GET /api/admin/analytics/fare-history/routes` (same permissions as the other analytics reports).

## Retention

Rows are deleted 30 days after their travel date (daily cron, `purgeFareHistory`; only this table).

## Release

API + Admin with `release-api-admin.yml` (`allowed_migrations` = `0004_fare_history.sql`).
