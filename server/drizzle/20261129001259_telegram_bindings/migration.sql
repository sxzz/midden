-- Viewers bind a Telegram account (`#users/telegram.ts`): the Mini App
-- signs them in by it and the bot answers them, through a one-time link
-- made in Settings.
CREATE TABLE `telegram_bind_tokens` (
	`user_id` text PRIMARY KEY,
	`digest` text NOT NULL UNIQUE,
	`sealed_token` blob NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_telegram_bind_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `telegram_bindings` (
	`user_id` text PRIMARY KEY,
	`telegram_id` text NOT NULL UNIQUE,
	`name` text NOT NULL,
	`username` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_telegram_bindings_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `telegram_bind_tokens_expires` ON `telegram_bind_tokens` (`expires_at`);--> statement-breakpoint
-- A /passkey link is now for whoever sent /passkey. Until now only the
-- admin could, so the links still open are theirs.
CREATE TABLE `__new_passkey_tokens` (
	`digest` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`origin` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_passkey_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_passkey_tokens` (`digest`, `user_id`, `origin`, `expires_at`)
SELECT `digest`, (SELECT `id` FROM `users` WHERE `role` = 'admin'), `origin`, `expires_at`
FROM `passkey_tokens`;--> statement-breakpoint
DROP TABLE `passkey_tokens`;--> statement-breakpoint
ALTER TABLE `__new_passkey_tokens` RENAME TO `passkey_tokens`;--> statement-breakpoint
CREATE INDEX `passkey_tokens_expires` ON `passkey_tokens` (`expires_at`);--> statement-breakpoint
CREATE INDEX `passkey_tokens_user` ON `passkey_tokens` (`user_id`);--> statement-breakpoint
-- /show and /refresh are gone: their messages are not sent any more, and
-- every delivery left is a submission's.
DELETE FROM `telegram_deliveries` WHERE `kind` <> 'submission';--> statement-breakpoint
DROP INDEX `telegram_deliveries_message`;--> statement-breakpoint
ALTER TABLE `telegram_deliveries` DROP COLUMN `kind`;
