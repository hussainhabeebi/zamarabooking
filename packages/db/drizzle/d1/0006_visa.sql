-- Visa and document services on the website (docs/visa.md): the price list (Admin → Visa) and customer
-- applications with their uploaded documents. New tables only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `visa_services` (
	`id` text PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))) NOT NULL,
	`tenant_id` text NOT NULL,
	`country` text NOT NULL,
	`category` text DEFAULT 'VISA' NOT NULL,
	`name` text NOT NULL,
	`duration` text,
	`adult_price` numeric,
	`child_price` numeric,
	`currency` text DEFAULT 'INR' NOT NULL,
	`requirements` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `visa_services_tenant_idx` ON `visa_services` (`tenant_id`,`active`,`sort_order`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `visa_applications` (
	`id` text PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))) NOT NULL,
	`tenant_id` text NOT NULL,
	`reference` text NOT NULL,
	`service_id` text,
	`service` text NOT NULL,
	`adults` integer DEFAULT 1 NOT NULL,
	`children` integer DEFAULT 0 NOT NULL,
	`travel_date` text,
	`name` text NOT NULL,
	`phone` text NOT NULL,
	`email` text,
	`notes` text,
	`attachments` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'NEW' NOT NULL,
	`estimated_amount` numeric,
	`quoted_amount` numeric,
	`currency` text DEFAULT 'INR' NOT NULL,
	`admin_note` text,
	`internal_note` text,
	`user_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `visa_applications_reference_idx` ON `visa_applications` (`tenant_id`,`reference`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `visa_applications_tenant_status_idx` ON `visa_applications` (`tenant_id`,`status`,`created_at`);
