// Group fares from the client's Google Sheet (migration 0009_group_sheet.sql, docs/group-sheet.md).
// No foreign keys, like the other website-only tables.
import { pgTable, text, integer, timestamp, index, uniqueIndex } from "./columns.js";
import { NOW } from "./columns.js";

export const groupSheetRows = pgTable("group_sheet_rows", {
  id:                  text("id").primaryKey(),
  tenantId:            text("tenant_id").notNull(),
  rowKey:              text("row_key").notNull(),          // the sheet's "Zamra ID" cell
  manualFareId:        text("manual_fare_id"),
  sheetSeats:          integer("sheet_seats"),
  apiFlightNumber:     text("api_flight_number"),
  apiDepartureTime:    text("api_departure_time"),
  apiArrivalTime:      text("api_arrival_time"),
  apiArrivalDayOffset: integer("api_arrival_day_offset"),
  checkStatus:         text("check_status"),               // OK | FILLED | MISMATCH | NOT_FOUND | KEPT | ERROR
  checkNote:           text("check_note"),
  checkedSignature:    text("checked_signature"),
  keptSignature:       text("kept_signature"),
  checkedAt:           timestamp("checked_at", { withTimezone: true }),
  createdAt:           timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:           timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  keyUq: uniqueIndex("group_sheet_rows_key_uq").on(t.tenantId, t.rowKey),
}));

export const flightChecks = pgTable("flight_checks", {
  id:                  text("id").primaryKey(),
  tenantId:            text("tenant_id").notNull(),
  rowKey:              text("row_key").notNull(),
  sheetRow:            integer("sheet_row"),
  origin:              text("origin").notNull(),
  destination:         text("destination").notNull(),
  travelDate:          text("travel_date").notNull(),
  airline:             text("airline"),
  sheetFlightNumber:   text("sheet_flight_number"),
  sheetDepartureTime:  text("sheet_departure_time"),
  sheetArrivalTime:    text("sheet_arrival_time"),
  apiFlightNumber:     text("api_flight_number"),
  apiDepartureTime:    text("api_departure_time"),
  apiArrivalTime:      text("api_arrival_time"),
  apiArrivalDayOffset: integer("api_arrival_day_offset"),
  status:              text("status").notNull().default("PENDING"),   // PENDING | ACCEPTED | KEPT | SUPERSEDED
  decidedBy:           text("decided_by"),
  decidedAt:           timestamp("decided_at", { withTimezone: true }),
  createdAt:           timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  statusIdx: index("flight_checks_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
}));
