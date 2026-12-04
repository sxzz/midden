-- In groups, a delivery's progress and errors go to the user who asked
-- alone (Bot API ephemeral messages); the status message may be one.
-- Where Telegram refuses them, they are dropped, never shown to all.
ALTER TABLE `telegram_deliveries` ADD `receiver_id` text;--> statement-breakpoint
ALTER TABLE `telegram_deliveries` ADD `receiver_refused` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `telegram_deliveries` ADD `ephemeral` integer DEFAULT false NOT NULL;