import { pgTable, text, timestamp, index } from "./columns.js";
import { NOW, UUID, textArray } from "./columns.js";
import { sql } from "drizzle-orm";
import { tenants } from "./tenant.js";

// Emails sent through Resend (or skipped / failed) — Admin → Settings → Email.
export const emailLogs = pgTable("email_logs", {
  id:         text("id").primaryKey().default(UUID),
  tenantId:   text("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
  toEmail:    text("to_email").notNull(),
  subject:    text("subject").notNull(),
  category:   text("category").notNull(),
  status:     text("status").notNull(),
  providerId: text("provider_id"),
  error:      text("error"),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  tenantIdx: index("email_logs_tenant_idx").on(t.tenantId, t.createdAt),
}));

// WhatsApp messages (Cloud API / Chatwoot) and their delivery status from the Meta webhook
// (migration 0003_whatsapp_logs.sql). No foreign keys: rows outlive bookings and tenants.
export const whatsappLogs = pgTable("whatsapp_logs", {
  id:         text("id").primaryKey().default(UUID),
  tenantId:   text("tenant_id"),
  toPhone:    text("to_phone").notNull(),
  category:   text("category").notNull(),   // alert | booking | payment | ticket | reminder | checkout | otp | agency | general
  template:   text("template"),
  via:        text("via"),                  // cloud | chatwoot
  status:     text("status").notNull(),     // SENT | DELIVERED | READ | FAILED | SKIPPED
  providerId: text("provider_id"),
  bookingId:  text("booking_id"),
  error:      text("error"),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:  timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  tenantIdx:   index("whatsapp_logs_tenant_idx").on(t.tenantId, t.createdAt),
  providerIdx: index("whatsapp_logs_provider_idx").on(t.providerId),
}));
