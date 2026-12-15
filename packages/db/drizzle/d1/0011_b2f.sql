-- ZAMRA B2F (docs/b2f.md): freelancer registration, courses and classes, manual course payments, central
-- booking requests, customer management, posters, star ranking, notifications. New tables only; nothing
-- existing changes.
CREATE TABLE IF NOT EXISTS `b2f_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`course_id` text NOT NULL,
	`title` text NOT NULL,
	`instructions` text,
	`due_at` text,
	`max_score` integer DEFAULT 10 NOT NULL,
	`reminder_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_assignments_course_idx` ON `b2f_assignments` (`course_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_booking_events` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`request_id` text NOT NULL,
	`actor` text NOT NULL,
	`actor_id` text,
	`text` text,
	`from_status` text,
	`to_status` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_booking_events_req_idx` ON `b2f_booking_events` (`request_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_booking_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`request_no` integer NOT NULL,
	`freelancer_id` text NOT NULL,
	`customer_id` text,
	`customer_name` text NOT NULL,
	`customer_phone` text,
	`customer_email` text,
	`trip_type` text DEFAULT 'ONE_WAY' NOT NULL,
	`origin` text NOT NULL,
	`destination` text NOT NULL,
	`depart_date` text NOT NULL,
	`return_date` text,
	`adults` integer DEFAULT 1 NOT NULL,
	`children` integer DEFAULT 0 NOT NULL,
	`infants` integer DEFAULT 0 NOT NULL,
	`cabin` text DEFAULT 'ECONOMY' NOT NULL,
	`preferred_airline` text,
	`passengers` text,
	`notes` text,
	`status` text DEFAULT 'SUBMITTED' NOT NULL,
	`quoted_fare` numeric,
	`currency` text DEFAULT 'INR' NOT NULL,
	`quote_note` text,
	`pnr` text,
	`ticket_numbers` text,
	`airline` text,
	`handled_by` text,
	`quoted_at` text,
	`quote_reminder_at` text,
	`ticketed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_booking_requests_no_uq` ON `b2f_booking_requests` (`tenant_id`,`request_no`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_booking_requests_status_idx` ON `b2f_booking_requests` (`tenant_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_booking_requests_owner_idx` ON `b2f_booking_requests` (`freelancer_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_classes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`course_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`kind` text DEFAULT 'LIVE' NOT NULL,
	`scheduled_at` text,
	`duration_min` integer DEFAULT 60 NOT NULL,
	`meeting_url` text,
	`video_url` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`reminder_day_at` text,
	`reminder_hour_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_classes_course_idx` ON `b2f_classes` (`course_id`,`sort_order`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_courses` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`summary` text,
	`description` text,
	`level` text,
	`duration` text,
	`price` numeric DEFAULT '0' NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`highlights` text,
	`mentor_id` text,
	`is_published` integer DEFAULT 0 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_courses_slug_uq` ON `b2f_courses` (`tenant_id`,`slug`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_customers` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`name` text NOT NULL,
	`phone` text,
	`email` text,
	`origin` text,
	`destination` text,
	`travel_date` text,
	`passengers` text,
	`booking_status` text DEFAULT 'ENQUIRY' NOT NULL,
	`follow_up_status` text DEFAULT 'PENDING' NOT NULL,
	`follow_up_at` text,
	`notes` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_customers_owner_idx` ON `b2f_customers` (`freelancer_id`,`updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_customers_follow_idx` ON `b2f_customers` (`tenant_id`,`follow_up_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_enquiries` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`phone` text,
	`email` text,
	`message` text,
	`status` text DEFAULT 'NEW' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_enquiries_status_idx` ON `b2f_enquiries` (`tenant_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_enrollments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`course_id` text NOT NULL,
	`status` text DEFAULT 'PENDING_PAYMENT' NOT NULL,
	`completed_classes` text,
	`activated_at` text,
	`completed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_enrollments_uq` ON `b2f_enrollments` (`freelancer_id`,`course_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_enrollments_status_idx` ON `b2f_enrollments` (`tenant_id`,`status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_freelancers` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_no` integer NOT NULL,
	`name` text NOT NULL,
	`phone` text NOT NULL,
	`email` text,
	`password_hash` text NOT NULL,
	`city` text,
	`state` text,
	`experience` text,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`star_level` text DEFAULT 'STARTER' NOT NULL,
	`scores` text,
	`booking_mode` text DEFAULT 'CENTRAL' NOT NULL,
	`mentor_id` text,
	`admin_note` text,
	`last_login_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_freelancers_no_uq` ON `b2f_freelancers` (`tenant_id`,`freelancer_no`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_freelancers_phone_uq` ON `b2f_freelancers` (`tenant_id`,`phone`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_freelancers_status_idx` ON `b2f_freelancers` (`tenant_id`,`status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_materials` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`course_id` text,
	`title` text NOT NULL,
	`kind` text DEFAULT 'PDF' NOT NULL,
	`url` text,
	`file_key` text,
	`file_name` text,
	`file_type` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_materials_course_idx` ON `b2f_materials` (`tenant_id`,`course_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_mentors` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`phone` text,
	`email` text,
	`expertise` text,
	`bio` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`kind` text DEFAULT 'GENERAL' NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`link` text,
	`read_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_notifications_owner_idx` ON `b2f_notifications` (`freelancer_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`enrollment_id` text NOT NULL,
	`course_id` text NOT NULL,
	`amount` numeric NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`method` text,
	`transaction_id` text NOT NULL,
	`screenshot_key` text,
	`screenshot_type` text,
	`status` text DEFAULT 'SUBMITTED' NOT NULL,
	`review_note` text,
	`reviewed_by` text,
	`reviewed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_payments_status_idx` ON `b2f_payments` (`tenant_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_payments_txn_uq` ON `b2f_payments` (`tenant_id`,`transaction_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_posters` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`kind` text DEFAULT 'FARE' NOT NULL,
	`title` text NOT NULL,
	`caption` text,
	`origin` text,
	`destination` text,
	`fare` numeric,
	`travel_date` text,
	`valid_until` text,
	`image_key` text,
	`image_type` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_posters_kind_idx` ON `b2f_posters` (`tenant_id`,`kind`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_rank_history` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`from_level` text,
	`to_level` text NOT NULL,
	`scores` text,
	`note` text,
	`changed_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_rank_history_owner_idx` ON `b2f_rank_history` (`freelancer_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`assignment_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`answer` text,
	`link` text,
	`status` text DEFAULT 'SUBMITTED' NOT NULL,
	`score` integer,
	`feedback` text,
	`submitted_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`reviewed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_submissions_uq` ON `b2f_submissions` (`assignment_id`,`freelancer_id`);
