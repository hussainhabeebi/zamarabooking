-- Website sign-ins with name + mobile number (no OTP): one row per mobile number.
-- Admin → Analytics → Sign-ins. New table only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `site_entries` (
	`id` text PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))) NOT NULL,
	`tenant_id` text NOT NULL,
	`phone` text NOT NULL,
	`name` text NOT NULL,
	`entries` integer DEFAULT 1 NOT NULL,
	`first_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `site_entries_tenant_phone_idx` ON `site_entries` (`tenant_id`,`phone`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `site_entries_tenant_seen_idx` ON `site_entries` (`tenant_id`,`last_seen_at`);
