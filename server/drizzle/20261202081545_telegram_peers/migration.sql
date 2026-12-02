CREATE TABLE `telegram_peers` (
	`connection_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`access_hash` text NOT NULL,
	`username` text DEFAULT '' NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `telegram_peers_pk` PRIMARY KEY(`connection_id`, `channel_id`)
);
--> statement-breakpoint
CREATE INDEX `telegram_peers_username` ON `telegram_peers` (`connection_id`,`username`) WHERE "telegram_peers"."username" <> '';