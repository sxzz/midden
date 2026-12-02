ALTER TABLE `connections` ADD `user_id` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_account_selections` (
	`adapter_id` text NOT NULL,
	`user_id` text DEFAULT '' NOT NULL,
	`connection_id` text,
	CONSTRAINT `account_selections_pk` PRIMARY KEY(`adapter_id`, `user_id`)
);
--> statement-breakpoint
INSERT INTO `__new_account_selections`(`adapter_id`, `connection_id`) SELECT `adapter_id`, `connection_id` FROM `account_selections`;--> statement-breakpoint
DROP TABLE `account_selections`;--> statement-breakpoint
ALTER TABLE `__new_account_selections` RENAME TO `account_selections`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
DROP INDEX `connections_account`;--> statement-breakpoint
CREATE UNIQUE INDEX `connections_scoped_account` ON `connections` (`adapter_id`,`provider_id`,`account_id`,coalesce("user_id", '')) WHERE "connections"."state" <> 'revoked' AND "connections"."account_id" IS NOT NULL AND "connections"."account_id" <> '';