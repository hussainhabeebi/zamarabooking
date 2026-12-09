// Group fare booking requests (migration 0010_group_requests.sql, docs/group-requests.md).
// No foreign keys, like the other website-only tables.
import { pgTable, text, integer, timestamp, decimal, index, uniqueIndex } from "./columns.js";
import { NOW } from "./columns.js";

export const groupRequests = pgTable("group_requests", {
  id:               text("id").primaryKey(),
  tenantId:         text("tenant_id").notNull(),
  requestNo:        integer("request_no").notNull(),     // shown as GR1001
  manualFareId:     text("manual_fare_id").notNull(),
  userId:           text("user_id"),
  visitorId:        text("visitor_id"),
  name:             text("name"),
  phone:            text("phone"),                       // WhatsApp number
  email:            text("email"),
  origin:           text("origin").notNull(),
  destination:      text("destination").notNull(),
  travelDate:       text("travel_date").notNull(),
  airline:          text("airline"),
  airlineName:      text("airline_name"),
  flightNumber:     text("flight_number"),
  departureTime:    text("departure_time"),
  arrivalTime:      text("arrival_time"),
  arrivalDayOffset: integer("arrival_day_offset").notNull().default(0),
  checkedBaggage:   text("checked_baggage"),
  cabinBaggage:     text("cabin_baggage"),
  adults:           integer("adults").notNull().default(1),
  children:         integer("children").notNull().default(0),
  infants:          integer("infants").notNull().default(0),
  fareTotal:        decimal("fare_total"),
  currency:         text("currency").notNull().default("INR"),
  status:           text("status").notNull().default("NEW"),
  submittedAt:      timestamp("submitted_at", { withTimezone: true }),
  alertSentAt:      timestamp("alert_sent_at", { withTimezone: true }),
  followUpAt:       text("follow_up_at"),               // YYYY-MM-DD
  createdAt:        timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:        timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  noUq:      uniqueIndex("group_requests_no_uq").on(t.tenantId, t.requestNo),
  statusIdx: index("group_requests_status_idx").on(t.tenantId, t.status, t.createdAt),
  fareIdx:   index("group_requests_fare_idx").on(t.tenantId, t.manualFareId),
}));

export const groupRequestNotes = pgTable("group_request_notes", {
  id:         text("id").primaryKey(),
  tenantId:   text("tenant_id").notNull(),
  requestId:  text("request_id").notNull(),
  staffId:    text("staff_id"),
  kind:       text("kind").notNull().default("NOTE"),   // NOTE | CALL | WHATSAPP | STATUS | SYSTEM
  text:       text("text"),
  fromStatus: text("from_status"),
  toStatus:   text("to_status"),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  reqIdx: index("group_request_notes_req_idx").on(t.requestId, t.createdAt),
}));
