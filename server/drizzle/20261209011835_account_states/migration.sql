CREATE TABLE `account_states` (
	`id` text PRIMARY KEY,
	`entity_id` text NOT NULL,
	`collection_id` text,
	`state` text NOT NULL,
	`since` integer NOT NULL,
	`confirmed_at` integer,
	`seen_at` integer NOT NULL,
	`ended_at` integer,
	CONSTRAINT `fk_account_states_entity_id_entities_id_fk` FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_account_states_collection_id_collections_id_fk` FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `account_states_entity` ON `account_states` (`entity_id`,`since`);--> statement-breakpoint
CREATE INDEX `account_states_current` ON `account_states` (`state`,`entity_id`) WHERE "account_states"."confirmed_at" IS NOT NULL AND "account_states"."ended_at" IS NULL;--> statement-breakpoint
-- What the library's filters select moves with an account's state, as
-- with a collection's own (`library_version_source_state`).
CREATE TRIGGER `library_version_account_states_insert` AFTER INSERT ON `account_states`
WHEN new.`confirmed_at` IS NOT NULL BEGIN
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;--> statement-breakpoint
CREATE TRIGGER `library_version_account_states_update` AFTER UPDATE OF `state`, `confirmed_at`, `ended_at`, `entity_id` ON `account_states` BEGIN
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;--> statement-breakpoint
CREATE TRIGGER `library_version_account_states_delete` AFTER DELETE ON `account_states`
WHEN old.`confirmed_at` IS NOT NULL BEGIN
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;
