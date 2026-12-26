// ZAMRA B2F — freelancer training, ticketing support and business growth (migration 0011_b2f.sql,
// docs/b2f.md). Own tables only; nothing existing changes. No foreign keys, like the other website tables.
import { pgTable, text, integer, timestamp, decimal, jsonb, boolean, index, uniqueIndex, NOW } from "./columns.js";

export interface B2fScores { training: number; knowledge: number; accuracy: number; service: number; business: number }
export interface B2fPassenger { type: "ADT" | "CHD" | "INF"; title?: string; firstName: string; lastName: string; dob?: string; passport?: string }

/** One freelancer (separate login from website customers and agency users). Shown as ZB2F1001. */
export const b2fFreelancers = pgTable("b2f_freelancers", {
  id:            text("id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  freelancerNo:  integer("freelancer_no").notNull(),
  name:          text("name").notNull(),
  phone:         text("phone").notNull(),          // E.164
  email:         text("email"),
  passwordHash:  text("password_hash").notNull(),
  city:          text("city"),
  state:         text("state"),
  experience:    text("experience"),
  // PENDING (needs approval, if switched on) · ACTIVE · SUSPENDED · REJECTED
  status:        text("status").notNull().default("ACTIVE"),
  // STARTER · STAR1 · STAR2 · STAR3 · STAR4
  starLevel:     text("star_level").notNull().default("STARTER"),
  scores:        jsonb("scores").$type<B2fScores>(),
  // CENTRAL (mode 1) · DIRECT_REQUESTED · DIRECT_APPROVED (mode 2) · DIRECT_REJECTED
  bookingMode:   text("booking_mode").notNull().default("CENTRAL"),
  mentorId:      text("mentor_id"),
  adminNote:     text("admin_note"),
  lastLoginAt:   timestamp("last_login_at", { withTimezone: true }),
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:     timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  noUq:    uniqueIndex("b2f_freelancers_no_uq").on(t.tenantId, t.freelancerNo),
  phoneUq: uniqueIndex("b2f_freelancers_phone_uq").on(t.tenantId, t.phone),
  statusIdx: index("b2f_freelancers_status_idx").on(t.tenantId, t.status),
}));

export const b2fMentors = pgTable("b2f_mentors", {
  id:        text("id").primaryKey(),
  tenantId:  text("tenant_id").notNull(),
  name:      text("name").notNull(),
  phone:     text("phone"),
  email:     text("email"),
  expertise: text("expertise"),
  bio:       text("bio"),
  isActive:  boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
});

export const b2fCourses = pgTable("b2f_courses", {
  id:          text("id").primaryKey(),
  tenantId:    text("tenant_id").notNull(),
  slug:        text("slug").notNull(),
  title:       text("title").notNull(),
  summary:     text("summary"),
  description: text("description"),
  level:       text("level"),
  duration:    text("duration"),
  price:       decimal("price").notNull().default("0"),
  currency:    text("currency").notNull().default("INR"),
  highlights:  jsonb("highlights").$type<string[]>(),
  mentorId:    text("mentor_id"),
  isPublished: boolean("is_published").notNull().default(false),
  sortOrder:   integer("sort_order").notNull().default(0),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:   timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ slugUq: uniqueIndex("b2f_courses_slug_uq").on(t.tenantId, t.slug) }));

/** A class of a course: LIVE (scheduled, with a meeting link) or RECORDED (video link). */
export const b2fClasses = pgTable("b2f_classes", {
  id:             text("id").primaryKey(),
  tenantId:       text("tenant_id").notNull(),
  courseId:       text("course_id").notNull(),
  title:          text("title").notNull(),
  description:    text("description"),
  kind:           text("kind").notNull().default("LIVE"),
  scheduledAt:    timestamp("scheduled_at", { withTimezone: true }),
  durationMin:    integer("duration_min").notNull().default(60),
  meetingUrl:     text("meeting_url"),
  videoUrl:       text("video_url"),
  sortOrder:      integer("sort_order").notNull().default(0),
  reminderDayAt:  timestamp("reminder_day_at", { withTimezone: true }),   // "tomorrow" reminder sent
  reminderHourAt: timestamp("reminder_hour_at", { withTimezone: true }),  // "starts soon" reminder sent
  createdAt:      timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ courseIdx: index("b2f_classes_course_idx").on(t.courseId, t.sortOrder) }));

/** Study material: a file in R2 (fileKey) or a link (url). courseId null = for every active student. */
export const b2fMaterials = pgTable("b2f_materials", {
  id:        text("id").primaryKey(),
  tenantId:  text("tenant_id").notNull(),
  courseId:  text("course_id"),
  title:     text("title").notNull(),
  kind:      text("kind").notNull().default("PDF"),   // PDF · VIDEO · LINK · DOC · IMAGE
  url:       text("url"),
  fileKey:   text("file_key"),
  fileName:  text("file_name"),
  fileType:  text("file_type"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ courseIdx: index("b2f_materials_course_idx").on(t.tenantId, t.courseId) }));

export const b2fAssignments = pgTable("b2f_assignments", {
  id:           text("id").primaryKey(),
  tenantId:     text("tenant_id").notNull(),
  courseId:     text("course_id").notNull(),
  title:        text("title").notNull(),
  instructions: text("instructions"),
  dueAt:        timestamp("due_at", { withTimezone: true }),
  maxScore:     integer("max_score").notNull().default(10),
  reminderAt:   timestamp("reminder_at", { withTimezone: true }),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ courseIdx: index("b2f_assignments_course_idx").on(t.courseId) }));

export const b2fSubmissions = pgTable("b2f_submissions", {
  id:           text("id").primaryKey(),
  tenantId:     text("tenant_id").notNull(),
  assignmentId: text("assignment_id").notNull(),
  freelancerId: text("freelancer_id").notNull(),
  answer:       text("answer"),
  link:         text("link"),
  status:       text("status").notNull().default("SUBMITTED"),   // SUBMITTED · REVIEWED
  score:        integer("score"),
  feedback:     text("feedback"),
  submittedAt:  timestamp("submitted_at", { withTimezone: true }).notNull().default(NOW),
  reviewedAt:   timestamp("reviewed_at", { withTimezone: true }),
}, (t) => ({ uq: uniqueIndex("b2f_submissions_uq").on(t.assignmentId, t.freelancerId) }));

/** PENDING_PAYMENT → PAYMENT_SUBMITTED → ACTIVE (access) · REJECTED. completedClasses: class ids. */
export const b2fEnrollments = pgTable("b2f_enrollments", {
  id:               text("id").primaryKey(),
  tenantId:         text("tenant_id").notNull(),
  freelancerId:     text("freelancer_id").notNull(),
  courseId:         text("course_id").notNull(),
  status:           text("status").notNull().default("PENDING_PAYMENT"),
  completedClasses: jsonb("completed_classes").$type<string[]>(),
  activatedAt:      timestamp("activated_at", { withTimezone: true }),
  completedAt:      timestamp("completed_at", { withTimezone: true }),
  createdAt:        timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  uq: uniqueIndex("b2f_enrollments_uq").on(t.freelancerId, t.courseId),
  statusIdx: index("b2f_enrollments_status_idx").on(t.tenantId, t.status),
}));

/** Manual payment: the freelancer pays, enters the transaction ID and uploads the screenshot; staff verify. */
export const b2fPayments = pgTable("b2f_payments", {
  id:            text("id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  freelancerId:  text("freelancer_id").notNull(),
  enrollmentId:  text("enrollment_id").notNull(),
  courseId:      text("course_id").notNull(),
  amount:        decimal("amount").notNull(),
  currency:      text("currency").notNull().default("INR"),
  method:        text("method"),                    // UPI · BANK · CASH · OTHER
  transactionId: text("transaction_id").notNull(),
  screenshotKey: text("screenshot_key"),
  screenshotType: text("screenshot_type"),
  status:        text("status").notNull().default("SUBMITTED"),   // SUBMITTED · APPROVED · REJECTED
  reviewNote:    text("review_note"),
  reviewedBy:    text("reviewed_by"),
  reviewedAt:    timestamp("reviewed_at", { withTimezone: true }),
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  statusIdx: index("b2f_payments_status_idx").on(t.tenantId, t.status, t.createdAt),
  txnUq: uniqueIndex("b2f_payments_txn_uq").on(t.tenantId, t.transactionId),
}));

/** Daily fare posters (FARE) and marketing posters (MARKETING), shared by freelancers. */
export const b2fPosters = pgTable("b2f_posters", {
  id:          text("id").primaryKey(),
  tenantId:    text("tenant_id").notNull(),
  kind:        text("kind").notNull().default("FARE"),
  title:       text("title").notNull(),
  caption:     text("caption"),
  origin:      text("origin"),
  destination: text("destination"),
  fare:        decimal("fare"),
  travelDate:  text("travel_date"),
  validUntil:  text("valid_until"),                 // YYYY-MM-DD; hidden after this day
  imageKey:    text("image_key"),
  imageType:   text("image_type"),
  isActive:    boolean("is_active").notNull().default(true),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ kindIdx: index("b2f_posters_kind_idx").on(t.tenantId, t.kind, t.createdAt) }));

/** Each freelancer's own customers (customer management). */
export const b2fCustomers = pgTable("b2f_customers", {
  id:             text("id").primaryKey(),
  tenantId:       text("tenant_id").notNull(),
  freelancerId:   text("freelancer_id").notNull(),
  name:           text("name").notNull(),
  phone:          text("phone"),
  email:          text("email"),
  origin:         text("origin"),
  destination:    text("destination"),
  travelDate:     text("travel_date"),
  passengers:     jsonb("passengers").$type<B2fPassenger[]>(),
  bookingStatus:  text("booking_status").notNull().default("ENQUIRY"),   // ENQUIRY · QUOTED · BOOKED · TRAVELLED · LOST
  followUpStatus: text("follow_up_status").notNull().default("PENDING"), // PENDING · CONTACTED · INTERESTED · NOT_INTERESTED · DONE
  followUpAt:     text("follow_up_at"),                                  // YYYY-MM-DD
  notes:          text("notes"),
  createdAt:      timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:      timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  ownerIdx: index("b2f_customers_owner_idx").on(t.freelancerId, t.updatedAt),
  followIdx: index("b2f_customers_follow_idx").on(t.tenantId, t.followUpAt),
}));

/** Mode 1 — central ZAMRA booking: the freelancer sends customer details, ZAMRA quotes and tickets. */
export const b2fBookingRequests = pgTable("b2f_booking_requests", {
  id:            text("id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  requestNo:     integer("request_no").notNull(),     // shown as BR1001
  freelancerId:  text("freelancer_id").notNull(),
  customerId:    text("customer_id"),
  customerName:  text("customer_name").notNull(),
  customerPhone: text("customer_phone"),
  customerEmail: text("customer_email"),
  tripType:      text("trip_type").notNull().default("ONE_WAY"),   // ONE_WAY · ROUND_TRIP · MULTI_CITY
  origin:        text("origin").notNull(),
  destination:   text("destination").notNull(),
  departDate:    text("depart_date").notNull(),
  returnDate:    text("return_date"),
  adults:        integer("adults").notNull().default(1),
  children:      integer("children").notNull().default(0),
  infants:       integer("infants").notNull().default(0),
  cabin:         text("cabin").notNull().default("ECONOMY"),
  preferredAirline: text("preferred_airline"),
  passengers:    jsonb("passengers").$type<B2fPassenger[]>(),
  notes:         text("notes"),
  // SUBMITTED · IN_PROGRESS · QUOTED · APPROVED (freelancer accepted) · TICKETED · CANCELLED · REJECTED
  status:        text("status").notNull().default("SUBMITTED"),
  quotedFare:    decimal("quoted_fare"),
  currency:      text("currency").notNull().default("INR"),
  quoteNote:     text("quote_note"),
  pnr:           text("pnr"),
  ticketNumbers: text("ticket_numbers"),
  airline:       text("airline"),
  handledBy:     text("handled_by"),
  quotedAt:      timestamp("quoted_at", { withTimezone: true }),
  quoteReminderAt: timestamp("quote_reminder_at", { withTimezone: true }),
  ticketedAt:    timestamp("ticketed_at", { withTimezone: true }),
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
  updatedAt:     timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  noUq: uniqueIndex("b2f_booking_requests_no_uq").on(t.tenantId, t.requestNo),
  statusIdx: index("b2f_booking_requests_status_idx").on(t.tenantId, t.status, t.createdAt),
  ownerIdx: index("b2f_booking_requests_owner_idx").on(t.freelancerId, t.createdAt),
}));

/** Timeline of a booking request: status changes and messages between the freelancer and staff. */
export const b2fBookingEvents = pgTable("b2f_booking_events", {
  id:         text("id").primaryKey(),
  tenantId:   text("tenant_id").notNull(),
  requestId:  text("request_id").notNull(),
  actor:      text("actor").notNull(),         // FREELANCER · STAFF · SYSTEM
  actorId:    text("actor_id"),
  text:       text("text"),
  fromStatus: text("from_status"),
  toStatus:   text("to_status"),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ reqIdx: index("b2f_booking_events_req_idx").on(t.requestId, t.createdAt) }));

/** Website notifications (the bell). WhatsApp and email copies are logged by the existing senders. */
export const b2fNotifications = pgTable("b2f_notifications", {
  id:           text("id").primaryKey(),
  tenantId:     text("tenant_id").notNull(),
  freelancerId: text("freelancer_id").notNull(),
  kind:         text("kind").notNull().default("GENERAL"),
  title:        text("title").notNull(),
  body:         text("body"),
  link:         text("link"),
  readAt:       timestamp("read_at", { withTimezone: true }),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ ownerIdx: index("b2f_notifications_owner_idx").on(t.freelancerId, t.createdAt) }));

export const b2fRankHistory = pgTable("b2f_rank_history", {
  id:           text("id").primaryKey(),
  tenantId:     text("tenant_id").notNull(),
  freelancerId: text("freelancer_id").notNull(),
  fromLevel:    text("from_level"),
  toLevel:      text("to_level").notNull(),
  scores:       jsonb("scores").$type<B2fScores>(),
  note:         text("note"),
  changedBy:    text("changed_by"),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ ownerIdx: index("b2f_rank_history_owner_idx").on(t.freelancerId, t.createdAt) }));

/** Contact Us messages from the public B2F website. */
export const b2fEnquiries = pgTable("b2f_enquiries", {
  id:        text("id").primaryKey(),
  tenantId:  text("tenant_id").notNull(),
  name:      text("name").notNull(),
  phone:     text("phone"),
  email:     text("email"),
  message:   text("message"),
  status:    text("status").notNull().default("NEW"),   // NEW · CONTACTED · CLOSED
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({ statusIdx: index("b2f_enquiries_status_idx").on(t.tenantId, t.status, t.createdAt) }));

// ── Wallet (migration 0013_b2f_wallet.sql) ───────────────────────────────────
// A freelancer tops up by UPI QR (staff verify the UTR + screenshot) and pays approved fare quotes
// from the balance. The balance changes only by one conditional UPDATE … RETURNING (lib/b2f-wallet.ts),
// and every change is written to the ledger.

/** One wallet per freelancer (INR). */
export const b2fWallets = pgTable("b2f_wallets", {
  freelancerId:  text("freelancer_id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  balance:       decimal("balance").notNull().default("0"),
  currency:      text("currency").notNull().default("INR"),
  updatedAt:     timestamp("updated_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  tenantIdx: index("b2f_wallets_tenant_idx").on(t.tenantId),
}));

/** Ledger: TOPUP (+) · BOOKING (−, a fare quote paid) · REFUND (+) · ADJUSTMENT (±, by staff). */
export const b2fWalletTxns = pgTable("b2f_wallet_txns", {
  id:            text("id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  freelancerId:  text("freelancer_id").notNull(),
  type:          text("type").notNull(),
  amount:        decimal("amount").notNull(),            // signed: + credit, − debit
  balanceAfter:  decimal("balance_after").notNull(),
  requestId:     text("request_id"),                     // BOOKING / REFUND: the booking request
  topupId:       text("topup_id"),                       // TOPUP: the verified top-up
  note:          text("note"),
  createdBy:     text("created_by"),                     // staff user (TOPUP approval, REFUND, ADJUSTMENT)
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  ownerIdx: index("b2f_wallet_txns_owner_idx").on(t.freelancerId, t.createdAt),
  requestUq: uniqueIndex("b2f_wallet_txns_request_uq").on(t.requestId, t.type),   // one payment and one refund per request
  topupUq: uniqueIndex("b2f_wallet_txns_topup_uq").on(t.topupId),                  // a top-up credits once
}));

/** A UPI top-up waiting for (or after) staff verification. */
export const b2fWalletTopups = pgTable("b2f_wallet_topups", {
  id:            text("id").primaryKey(),
  tenantId:      text("tenant_id").notNull(),
  freelancerId:  text("freelancer_id").notNull(),
  amount:        decimal("amount").notNull(),
  currency:      text("currency").notNull().default("INR"),
  transactionId: text("transaction_id").notNull(),       // UTR
  screenshotKey: text("screenshot_key"),
  screenshotType: text("screenshot_type"),
  status:        text("status").notNull().default("SUBMITTED"),   // SUBMITTED · APPROVED · REJECTED
  reviewNote:    text("review_note"),
  reviewedBy:    text("reviewed_by"),
  reviewedAt:    timestamp("reviewed_at", { withTimezone: true }),
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().default(NOW),
}, (t) => ({
  statusIdx: index("b2f_wallet_topups_status_idx").on(t.tenantId, t.status, t.createdAt),
  ownerIdx: index("b2f_wallet_topups_owner_idx").on(t.freelancerId, t.createdAt),
  txnUq: uniqueIndex("b2f_wallet_topups_txn_uq").on(t.tenantId, t.transactionId),
}));
