-- ZAMRA B2F wallet (docs/b2f.md): UPI QR top-ups verified by staff, fare quotes paid from the balance,
-- refunds and staff adjustments. New tables only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `b2f_wallets` (
	`freelancer_id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`balance` numeric DEFAULT '0' NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_wallets_tenant_idx` ON `b2f_wallets` (`tenant_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_wallet_txns` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`type` text NOT NULL,
	`amount` numeric NOT NULL,
	`balance_after` numeric NOT NULL,
	`request_id` text,
	`topup_id` text,
	`note` text,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_wallet_txns_owner_idx` ON `b2f_wallet_txns` (`freelancer_id`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_wallet_txns_request_uq` ON `b2f_wallet_txns` (`request_id`,`type`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_wallet_txns_topup_uq` ON `b2f_wallet_txns` (`topup_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `b2f_wallet_topups` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`freelancer_id` text NOT NULL,
	`amount` numeric NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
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
CREATE INDEX IF NOT EXISTS `b2f_wallet_topups_status_idx` ON `b2f_wallet_topups` (`tenant_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `b2f_wallet_topups_owner_idx` ON `b2f_wallet_topups` (`freelancer_id`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `b2f_wallet_topups_txn_uq` ON `b2f_wallet_topups` (`tenant_id`,`transaction_id`);
