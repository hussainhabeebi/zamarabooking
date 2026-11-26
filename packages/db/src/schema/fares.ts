// Fare history (migration 0004_fare_history.sql, docs/fare-history.md): the lowest one-way economy
// fare per adult seen for a route and travel date, one row per India day it was seen. Filled by live
// customer searches and the fare-alert re-check; no extra supplier calls. No foreign keys.
import { pgTable, text, integer, date, char, timestamp, index, primaryKey } from "./columns.js";
import { NOW } from "./columns.js";

export const fareHistory = pgTable("fare_history", {
  tenantId:    text("tenant_id").notNull(),
  origin:      char("origin", { length: 3 }).notNull(),
  destination: char("destination", { length: 3 }).notNull(),
  travelDate:  date("travel_date").notNull(),
  currency:    text("currency").notNull(),
  day:         date("day").notNull(),               // India day the fare was seen
  minPrice:    integer("min_price").notNull(),      // lowest that day (per adult, with markup)
  lastPrice:   integer("last_price").notNull(),     // latest seen that day
  samples:     integer("samples").notNull().default(1),
  updatedAt:   timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  pk:        primaryKey({ columns: [t.tenantId, t.origin, t.destination, t.travelDate, t.currency, t.day] }),
  travelIdx: index("fare_history_travel_idx").on(t.travelDate),
}));
