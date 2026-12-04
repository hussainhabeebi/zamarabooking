// Customers & leads (migration 0007_customers_crm.sql, docs/crm.md). No foreign keys, like the other
// website-only tables; links to users / bookings are kept by the code.
//   customer_numbers  one permanent number per customer account (shown as ZB10001); never reused
//   leads             one sales lead per customer (status, route of interest, assigned staff, follow-up date)
//   lead_activities   the lead's history: notes, calls, WhatsApp, emails, status / assignment changes, automatic rules
import { pgTable, text, integer, timestamp, decimal, index, uniqueIndex } from "./columns.js";
import { NOW } from "./columns.js";

export const customerNumbers = pgTable("customer_numbers", {
  userId:     text("user_id").primaryKey(),
  tenantId:   text("tenant_id").notNull(),
  customerNo: integer("customer_no").notNull(),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  noIdx: uniqueIndex("customer_numbers_tenant_no_uq").on(t.tenantId, t.customerNo),
}));

export const leads = pgTable("leads", {
  id:            text("id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  userId:        text("user_id"),
  name:          text("name"),
  phone:         text("phone"),
  email:         text("email"),
  status:        text("status").notNull().default("NEW"),
  origin:        text("origin"),
  destination:   text("destination"),
  departureDate: text("departure_date"),
  searches:      integer("searches").notNull().default(0),
  lastSearchAt:  timestamp("last_search_at", { withTimezone: true }),
  lowestFare:    decimal("lowest_fare", { precision: 14, scale: 2 }),
  currency:      text("currency"),
  assignedTo:    text("assigned_to"),
  followUpAt:    timestamp("follow_up_at", { withTimezone: true }),
  source:        text("source").notNull().default("AUTO"),   // AUTO | MANUAL
  bookingId:     text("booking_id"),
  createdBy:     text("created_by"),
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:     timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
  closedAt:      timestamp("closed_at", { withTimezone: true }),
}, (t) => ({
  userIdx:     uniqueIndex("leads_tenant_user_uq").on(t.tenantId, t.userId),
  statusIdx:   index("leads_tenant_status_idx").on(t.tenantId, t.status, t.updatedAt),
  assignedIdx: index("leads_tenant_assigned_idx").on(t.tenantId, t.assignedTo, t.followUpAt),
}));

export const leadActivities = pgTable("lead_activities", {
  id:         text("id").primaryKey(),
  tenantId:   text("tenant_id").notNull(),
  leadId:     text("lead_id").notNull(),
  staffId:    text("staff_id"),            // null = automatic rule
  kind:       text("kind").notNull(),      // NOTE | CALL | WHATSAPP | EMAIL | STATUS | ASSIGN | FOLLOW_UP | CREATED | SYSTEM
  text:       text("text"),
  fromStatus: text("from_status"),
  toStatus:   text("to_status"),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  leadIdx:  index("lead_activities_lead_idx").on(t.leadId, t.createdAt),
  staffIdx: index("lead_activities_staff_idx").on(t.tenantId, t.staffId, t.createdAt),
}));

// Sign-in history and search flights (migration 0008_signin_history_search_flights.sql, docs/crm.md).
//   customer_sign_ins     one row per customer sign-in: method (otp_whatsapp, otp_sms, password, register,
//                         password_reset, social:google…), device type and country. No IP address.
//   search_event_flights  the cheapest flight a search showed (one row per search_events row, latest answer)
export const customerSignIns = pgTable("customer_sign_ins", {
  id:        text("id").primaryKey(),
  tenantId:  text("tenant_id").notNull(),
  userId:    text("user_id").notNull(),
  method:    text("method").notNull(),
  device:    text("device"),
  country:   text("country"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  userIdx: index("customer_sign_ins_user_idx").on(t.tenantId, t.userId, t.createdAt),
}));

export const searchEventFlights = pgTable("search_event_flights", {
  searchEventId: text("search_event_id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  airlineCode:   text("airline_code"),
  airlineName:   text("airline_name"),
  flightNumber:  text("flight_number"),
  departureTime: text("departure_time"),
  stops:         integer("stops"),
  fare:          decimal("fare", { precision: 14, scale: 2 }),
  currency:      text("currency"),
  updatedAt:     timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
});
