-- Akbar special fares (AKB-SPCL, "Akbar groups") seen in customer searches, one row per flight + date,
-- for the view-only "AKBAR SPLR FARES" Google Sheet (docs/akbar-special-sheet.md). New table only;
-- nothing existing changes. Filled by live customer searches only (never an extra Akbar call).
CREATE TABLE IF NOT EXISTS `akbar_special_fares` (
	`tenant_id` text NOT NULL,
	`origin` text NOT NULL,
	`destination` text NOT NULL,
	`travel_date` text NOT NULL,
	`airline` text NOT NULL,
	`flight_number` text NOT NULL,
	`departure_time` text NOT NULL,
	`airline_name` text,
	`arrival_time` text,
	`arrival_day_offset` integer DEFAULT 0 NOT NULL,
	`stops` integer DEFAULT 0 NOT NULL,
	`price` integer NOT NULL,
	`currency` text NOT NULL,
	`checked_baggage` text,
	`cabin_baggage` text,
	`seats_left` integer,
	`fare_type` text NOT NULL,
	`first_seen` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_seen` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`tenant_id`, `travel_date`, `origin`, `destination`, `airline`, `flight_number`, `departure_time`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `akbar_special_fares_travel_idx` ON `akbar_special_fares` (`tenant_id`, `travel_date`);
