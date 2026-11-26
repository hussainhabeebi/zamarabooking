// Fare history (docs/fare-history.md): the lowest one-way economy fare per adult seen for a route and
// travel date, one row per India day. Written by every live customer search and by the fare-alert
// re-check (lib/fare-alert-sweep.ts) — never by an extra supplier call. Same price rules as the price
// calendar (lib/fare-insights.ts): per adult, including our markup, in the fares' own currency.
import { fareHistory } from "@zamrabooking/db/schema";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import type { Db } from "@zamrabooking/db";
import { cheapestPerAdult, observable, type SearchShape } from "./fare-insights.js";
import { istDay } from "./search-analytics.js";

/** Fare history rows are deleted this many days after the travel date. */
export const FARE_HISTORY_KEEP_DAYS = 30;
/** At most this many days are returned for one route + travel date. */
export const FARE_HISTORY_MAX_DAYS = 120;

type Fare = Parameters<typeof cheapestPerAdult>[0][number];

/** Records today's lowest fare for this search (one upsert); skips searches the calendar skips. */
export async function recordFareHistory(db: Db, tenantId: string, s: SearchShape, fares: Fare[], now = new Date()) {
  if (!observable(s)) return null;
  const price = cheapestPerAdult(fares, s.adults);
  if (price === null) return null;
  const row = {
    tenantId, origin: s.origin.toUpperCase(), destination: s.destination.toUpperCase(), travelDate: s.departureDate,
    currency: s.currency.toUpperCase(), day: istDay(now), minPrice: price, lastPrice: price, samples: 1, updatedAt: now,
  };
  await db.insert(fareHistory).values(row).onConflictDoUpdate({
    target: [fareHistory.tenantId, fareHistory.origin, fareHistory.destination, fareHistory.travelDate, fareHistory.currency, fareHistory.day],
    set: {
      minPrice: sql`min(${fareHistory.minPrice}, excluded.min_price)`,
      lastPrice: sql`excluded.last_price`,
      samples: sql`${fareHistory.samples} + 1`,
      updatedAt: sql`excluded.updated_at`,
    },
  });
  return price;
}

export interface FareHistoryDay { day: string; price: number; last: number; samples: number; change: number | null }

/** Day-by-day lowest fare for one route + travel date, oldest first, with the change from the day before. */
export async function readFareHistory(db: Db, tenantId: string, q: { origin: string; destination: string; travelDate: string; currency: string }) {
  const rows = await db.select({ day: fareHistory.day, price: fareHistory.minPrice, last: fareHistory.lastPrice, samples: fareHistory.samples })
    .from(fareHistory)
    .where(and(
      eq(fareHistory.tenantId, tenantId), eq(fareHistory.origin, q.origin.toUpperCase()), eq(fareHistory.destination, q.destination.toUpperCase()),
      eq(fareHistory.travelDate, q.travelDate), eq(fareHistory.currency, q.currency.toUpperCase()),
    ))
    .orderBy(asc(fareHistory.day))
    .limit(FARE_HISTORY_MAX_DAYS);
  const days: FareHistoryDay[] = rows.map((r, i) => ({ ...r, change: i === 0 ? null : r.price - rows[i - 1].price }));
  const prices = days.map((d) => d.price);
  return {
    days,
    first: days[0] ?? null, latest: days.at(-1) ?? null,
    lowest: prices.length ? Math.min(...prices) : null, highest: prices.length ? Math.max(...prices) : null,
  };
}

/** Retention: rows whose travel date is more than FARE_HISTORY_KEEP_DAYS days past. Touches only fare_history. */
export async function purgeFareHistory(db: Db, now = new Date()) {
  const cutoff = istDay(new Date(now.getTime() - FARE_HISTORY_KEEP_DAYS * 86_400_000));
  const r = await db.delete(fareHistory).where(lt(fareHistory.travelDate, cutoff)).returning({ d: fareHistory.day });
  return { fareHistory: r.length };
}

/** Routes with history seen since `sinceDay` (Admin picker), most sampled first. */
export async function fareHistoryRoutes(db: Db, tenantId: string, sinceDay: string, limit = 50) {
  return db.select({
    origin: fareHistory.origin, destination: fareHistory.destination, travelDate: fareHistory.travelDate, currency: fareHistory.currency,
    days: sql<number>`count(*)`, lowest: sql<number>`min(${fareHistory.minPrice})`, latestDay: sql<string>`max(${fareHistory.day})`,
  })
    .from(fareHistory)
    .where(and(eq(fareHistory.tenantId, tenantId), gte(fareHistory.day, sinceDay)))
    .groupBy(fareHistory.origin, fareHistory.destination, fareHistory.travelDate, fareHistory.currency)
    .orderBy(sql`count(*) desc`, asc(fareHistory.travelDate))
    .limit(limit);
}
