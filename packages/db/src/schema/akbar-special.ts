// Akbar special fares (AKB-SPCL) seen in customer searches (migration 0012_akbar_special_fares.sql,
// docs/akbar-special-sheet.md): one row per flight + travel date, for the view-only "AKBAR SPLR FARES"
// Google Sheet. Filled by live customer searches only; no extra supplier calls. No foreign keys.
import { pgTable, text, integer, date, timestamp, index, primaryKey } from "./columns.js";
import { NOW } from "./columns.js";

export const akbarSpecialFares = pgTable("akbar_special_fares", {
  tenantId:         text("tenant_id").notNull(),
  origin:           text("origin").notNull(),
  destination:      text("destination").notNull(),
  travelDate:       date("travel_date").notNull(),
  airline:          text("airline").notNull(),
  flightNumber:     text("flight_number").notNull(),     // "SV 713" (or "SV 713 / SV 304" with a change)
  departureTime:    text("departure_time").notNull(),    // HH:MM
  airlineName:      text("airline_name"),
  arrivalTime:      text("arrival_time"),                // HH:MM
  arrivalDayOffset: integer("arrival_day_offset").notNull().default(0),
  stops:            integer("stops").notNull().default(0),
  price:            integer("price").notNull(),          // one adult, with our markup (as on the website)
  currency:         text("currency").notNull(),
  checkedBaggage:   text("checked_baggage"),
  cabinBaggage:     text("cabin_baggage"),
  seatsLeft:        integer("seats_left"),
  fareType:         text("fare_type").notNull(),         // Akbar's FCType, e.g. AKB-SPCL
  firstSeen:        timestamp("first_seen", { withTimezone: true }).notNull().default(NOW),
  lastSeen:         timestamp("last_seen", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  pk:        primaryKey({ columns: [t.tenantId, t.travelDate, t.origin, t.destination, t.airline, t.flightNumber, t.departureTime] }),
  travelIdx: index("akbar_special_fares_travel_idx").on(t.tenantId, t.travelDate),
}));
