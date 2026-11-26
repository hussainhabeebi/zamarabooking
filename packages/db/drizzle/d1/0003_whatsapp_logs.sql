-- WhatsApp messages sent (or skipped / failed), and their Meta delivery status
-- (Admin → Reports → Notification delivery). New table only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `whatsapp_logs` (
	`id` text PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))) NOT NULL,
	`tenant_id` text,
	`to_phone` text NOT NULL,
	`category` text NOT NULL,
	`template` text,
	`via` text,
	`status` text NOT NULL,
	`provider_id` text,
	`booking_id` text,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `whatsapp_logs_tenant_idx` ON `whatsapp_logs` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `whatsapp_logs_provider_idx` ON `whatsapp_logs` (`provider_id`);
