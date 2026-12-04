-- Customer sign-in history and the flight shown on each search (docs/crm.md).
-- New tables only; nothing existing changes.
--   customer_sign_ins     one row per customer sign-in (how they signed in, device type, country). No IP address.
--   search_event_flights  the cheapest flight a search showed (airline, flight number), one row per search record.
CREATE TABLE IF NOT EXISTS `customer_sign_ins` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`method` text NOT NULL,
	`device` text,
	`country` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `customer_sign_ins_user_idx` ON `customer_sign_ins` (`tenant_id`,`user_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `search_event_flights` (
	`search_event_id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`airline_code` text,
	`airline_name` text,
	`flight_number` text,
	`departure_time` text,
	`stops` integer,
	`fare` numeric,
	`currency` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
