-- Group fares from the client's Google Sheet, with flight numbers / timings checked against a
-- flight-schedule API (docs/group-sheet.md). New tables only; nothing existing changes.
--   group_sheet_rows  one row per sheet row (by its "Zamra ID"): the group fare it became, the seats
--                     last read from the sheet and the flight number / times the API gave
--   flight_checks     a typed flight number or time that differs from the API, waiting for staff
--                     (Accept writes the API value into the sheet in red; Keep mine leaves the sheet)
CREATE TABLE IF NOT EXISTS `group_sheet_rows` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`row_key` text NOT NULL,
	`manual_fare_id` text,
	`sheet_seats` integer,
	`api_flight_number` text,
	`api_departure_time` text,
	`api_arrival_time` text,
	`api_arrival_day_offset` integer,
	`check_status` text,
	`check_note` text,
	`checked_signature` text,
	`kept_signature` text,
	`checked_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `group_sheet_rows_key_uq` ON `group_sheet_rows` (`tenant_id`,`row_key`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `flight_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`row_key` text NOT NULL,
	`sheet_row` integer,
	`origin` text NOT NULL,
	`destination` text NOT NULL,
	`travel_date` text NOT NULL,
	`airline` text,
	`sheet_flight_number` text,
	`sheet_departure_time` text,
	`sheet_arrival_time` text,
	`api_flight_number` text,
	`api_departure_time` text,
	`api_arrival_time` text,
	`api_arrival_day_offset` integer,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `flight_checks_tenant_status_idx` ON `flight_checks` (`tenant_id`,`status`,`created_at`);
