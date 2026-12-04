-- Customers & leads (docs/crm.md): customer numbers (ZB10001…), sales leads and their follow-up history.
-- New tables only; nothing existing changes. The INSERT gives every existing customer account a number,
-- oldest first, so the first customer is ZB10001.
CREATE TABLE IF NOT EXISTS `customer_numbers` (
	`user_id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`customer_no` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `customer_numbers_tenant_no_uq` ON `customer_numbers` (`tenant_id`,`customer_no`);
--> statement-breakpoint
INSERT OR IGNORE INTO `customer_numbers` (`user_id`, `tenant_id`, `customer_no`, `created_at`)
	SELECT `id`, `tenant_id`, 10000 + ROW_NUMBER() OVER (PARTITION BY `tenant_id` ORDER BY `created_at`, `id`), `created_at`
	FROM `users` WHERE `role` = 'CUSTOMER';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `leads` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text,
	`name` text,
	`phone` text,
	`email` text,
	`status` text DEFAULT 'NEW' NOT NULL,
	`origin` text,
	`destination` text,
	`departure_date` text,
	`searches` integer DEFAULT 0 NOT NULL,
	`last_search_at` text,
	`lowest_fare` numeric,
	`currency` text,
	`assigned_to` text,
	`follow_up_at` text,
	`source` text DEFAULT 'AUTO' NOT NULL,
	`booking_id` text,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`closed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `leads_tenant_user_uq` ON `leads` (`tenant_id`,`user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `leads_tenant_status_idx` ON `leads` (`tenant_id`,`status`,`updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `leads_tenant_assigned_idx` ON `leads` (`tenant_id`,`assigned_to`,`follow_up_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `lead_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`lead_id` text NOT NULL,
	`staff_id` text,
	`kind` text NOT NULL,
	`text` text,
	`from_status` text,
	`to_status` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `lead_activities_lead_idx` ON `lead_activities` (`lead_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `lead_activities_staff_idx` ON `lead_activities` (`tenant_id`,`staff_id`,`created_at`);
