CREATE TABLE `link_previews` (
	`id` text PRIMARY KEY,
	`identity` text NOT NULL,
	`url` text NOT NULL,
	`input` text NOT NULL,
	`adapter_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`connection_id` text,
	`user_id` text,
	`counted` integer DEFAULT false NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`payload` text,
	`resources` text,
	`error` text,
	`created_at` integer NOT NULL,
	`fetched_at` integer
);
--> statement-breakpoint
CREATE INDEX `link_previews_identity` ON `link_previews` (`identity`,`created_at`);--> statement-breakpoint
CREATE INDEX `link_previews_connection` ON `link_previews` (`connection_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `link_previews_created` ON `link_previews` (`created_at`);