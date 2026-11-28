// Website sign-ins with name + mobile number, no OTP (migration 0005_site_entries.sql,
// docs/customer-otp-login.md). One row per tenant + mobile number; NOT an account and gives no access to
// any customer data. No foreign keys.
import { pgTable, text, integer, timestamp, index, uniqueIndex } from "./columns.js";
import { NOW, UUID } from "./columns.js";

export const siteEntries = pgTable("site_entries", {
  id:          text("id").primaryKey().default(UUID),
  tenantId:    text("tenant_id").notNull(),
  phone:       text("phone").notNull(),             // E.164, e.g. +919846606766
  name:        text("name").notNull(),              // latest name given with this number
  entries:     integer("entries").notNull().default(1),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().default(NOW),
  lastSeenAt:  timestamp("last_seen_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  phoneIdx: uniqueIndex("site_entries_tenant_phone_idx").on(t.tenantId, t.phone),
  seenIdx:  index("site_entries_tenant_seen_idx").on(t.tenantId, t.lastSeenAt),
}));
