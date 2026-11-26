-- Fare history: lowest fare per adult seen per route + travel date, one row per India day
-- (Admin → Analytics → Fare alerts → Price history). New table only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `fare_history` (
	`tenant_id` text NOT NULL,
	`origin` text NOT NULL,
	`destination` text NOT NULL,
	`travel_date` text NOT NULL,
	`currency` text NOT NULL,
	`day` text NOT NULL,
	`min_price` integer NOT NULL,
	`last_price` integer NOT NULL,
	`samples` integer DEFAULT 1 NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`tenant_id`, `origin`, `destination`, `travel_date`, `currency`, `day`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fare_history_travel_idx` ON `fare_history` (`travel_date`);
