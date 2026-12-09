-- Group fare booking requests (docs/group-requests.md). New tables only; nothing existing changes.
--   group_requests        one row when a customer opens BOOK GROUP FARE on a sheet group fare (NEW), marked
--                         SUBMITTED when they click REQUEST FOR BOOKING (staff WhatsApp alert). Customer,
--                         flight and fare are copied at that moment, so later sheet changes don't alter it.
--   group_request_notes   staff follow-up: notes, calls, WhatsApp, status changes
CREATE TABLE IF NOT EXISTS `group_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`request_no` integer NOT NULL,
	`manual_fare_id` text NOT NULL,
	`user_id` text,
	`visitor_id` text,
	`name` text,
	`phone` text,
	`email` text,
	`origin` text NOT NULL,
	`destination` text NOT NULL,
	`travel_date` text NOT NULL,
	`airline` text,
	`airline_name` text,
	`flight_number` text,
	`departure_time` text,
	`arrival_time` text,
	`arrival_day_offset` integer DEFAULT 0 NOT NULL,
	`checked_baggage` text,
	`cabin_baggage` text,
	`adults` integer DEFAULT 1 NOT NULL,
	`children` integer DEFAULT 0 NOT NULL,
	`infants` integer DEFAULT 0 NOT NULL,
	`fare_total` numeric,
	`currency` text DEFAULT 'INR' NOT NULL,
	`status` text DEFAULT 'NEW' NOT NULL,
	`submitted_at` text,
	`alert_sent_at` text,
	`follow_up_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `group_requests_no_uq` ON `group_requests` (`tenant_id`,`request_no`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `group_requests_status_idx` ON `group_requests` (`tenant_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `group_requests_fare_idx` ON `group_requests` (`tenant_id`,`manual_fare_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `group_request_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`request_id` text NOT NULL,
	`staff_id` text,
	`kind` text DEFAULT 'NOTE' NOT NULL,
	`text` text,
	`from_status` text,
	`to_status` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `group_request_notes_req_idx` ON `group_request_notes` (`request_id`,`created_at`);
