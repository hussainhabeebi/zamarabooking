// Visa and document services sold on the website (migration 0006_visa.sql, docs/visa.md).
// visa_services: the price list staff edit in Admin → Visa. visa_applications: customer applications with
// their uploaded documents (private R2 keys). No payment is taken online: staff confirm, then collect payment.
// No foreign keys, like the other website-only tables.
import { pgTable, text, integer, boolean, timestamp, decimal, jsonb, textArray, index, uniqueIndex } from "./columns.js";
import { NOW, UUID } from "./columns.js";

export const visaServices = pgTable("visa_services", {
  id:           text("id").primaryKey().default(UUID),
  tenantId:     text("tenant_id").notNull(),
  country:      text("country").notNull(),                  // "UAE", "Saudi Arabia"
  category:     text("category").notNull().default("VISA"), // VISA | DOCUMENT (attestation, apostille…)
  name:         text("name").notNull(),                     // "Dubai visit visa – 30 days"
  duration:     text("duration"),                           // processing time as shown, "1–2 days"
  adultPrice:   decimal("adult_price", { precision: 12, scale: 2 }),   // null = price on request
  childPrice:   decimal("child_price", { precision: 12, scale: 2 }),
  currency:     text("currency").notNull().default("INR"),
  requirements: textArray("requirements").notNull().default([]),       // documents the customer uploads
  notes:        text("notes"),
  sortOrder:    integer("sort_order").notNull().default(0),
  active:       boolean("active").notNull().default(true),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:    timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  tenantIdx: index("visa_services_tenant_idx").on(t.tenantId, t.active, t.sortOrder),
}));

export interface VisaAttachment { key: string; name: string; type: string; size: number; label: string }
export interface VisaServiceSnapshot {
  country: string; category: string; name: string; duration: string | null;
  adultPrice: number | null; childPrice: number | null; currency: string; requirements: string[];
}

export const visaApplications = pgTable("visa_applications", {
  id:           text("id").primaryKey().default(UUID),
  tenantId:     text("tenant_id").notNull(),
  reference:    text("reference").notNull(),                // VZ-XXXXXX, shown to the customer
  serviceId:    text("service_id"),
  service:      jsonb("service").$type<VisaServiceSnapshot>().notNull(),   // price list at the time of applying
  adults:       integer("adults").notNull().default(1),
  children:     integer("children").notNull().default(0),
  travelDate:   text("travel_date"),                        // YYYY-MM-DD
  name:         text("name").notNull(),
  phone:        text("phone").notNull(),                    // E.164
  email:        text("email"),
  notes:        text("notes"),
  attachments:  jsonb("attachments").$type<VisaAttachment[]>().notNull().default([]),
  status:       text("status").notNull().default("NEW"),   // NEW | IN_PROGRESS | DOCS_NEEDED | APPROVED | REJECTED | CANCELLED
  estimatedAmount: decimal("estimated_amount", { precision: 12, scale: 2 }),   // from the price list; null = on request
  quotedAmount: decimal("quoted_amount", { precision: 12, scale: 2 }),         // set by staff
  currency:     text("currency").notNull().default("INR"),
  adminNote:    text("admin_note"),                         // shown to the customer
  internalNote: text("internal_note"),                      // staff only
  userId:       text("user_id"),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:    timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  refIdx:    uniqueIndex("visa_applications_reference_idx").on(t.tenantId, t.reference),
  statusIdx: index("visa_applications_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
}));
