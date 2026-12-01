CREATE TABLE `login_tokens` (
	`digest` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`origin` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_login_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `login_tokens_expires` ON `login_tokens` (`expires_at`);--> statement-breakpoint
CREATE INDEX `login_tokens_user` ON `login_tokens` (`user_id`);