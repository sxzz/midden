-- Phase B, step 1 (docs/design/multi-user.md §10.3): tags, notes and folders
-- become each user's own, and who started a capture is kept. Everything
-- there is now is the admin's.
--
-- Migrations run in one transaction with foreign keys on, where
-- `PRAGMA foreign_keys=OFF` does nothing: dropping `tags` or `folders` to
-- rebuild them deletes the rows that reference them (`collection_tags`;
-- `watches` of a folder, which clears `updates.watch_id`; `folder_counts`).
-- So those rows are copied aside first and put back after.
CREATE TABLE `notes` (
	`user_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`note` text NOT NULL,
	CONSTRAINT `notes_pk` PRIMARY KEY(`user_id`, `collection_id`),
	CONSTRAINT `fk_notes_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_notes_collection_id_library_collection_id_fk` FOREIGN KEY (`collection_id`) REFERENCES `library`(`collection_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `notes_collection` ON `notes` (`collection_id`);
--> statement-breakpoint
INSERT INTO `notes` (`user_id`, `collection_id`, `note`)
SELECT (SELECT `id` FROM `users` WHERE `role` = 'admin'), `collection_id`, `note`
FROM `library` WHERE `note` <> '';
--> statement-breakpoint
-- The search rows of notes, keyed by user and collection now. Dropping the
-- table fires none of its triggers, so its index entries go first.
DROP TRIGGER `library_note_insert`;
--> statement-breakpoint
DROP TRIGGER `library_note_update`;
--> statement-breakpoint
DROP TRIGGER `library_note_delete`;
--> statement-breakpoint
INSERT INTO `note_fts` (`note_fts`) VALUES ('delete-all');
--> statement-breakpoint
INSERT INTO `note_cjk` (`note_cjk`) VALUES ('delete-all');
--> statement-breakpoint
DROP TABLE `note_search`;
--> statement-breakpoint
CREATE TABLE `note_search` (
	`id` integer PRIMARY KEY,
	`user_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`note` text NOT NULL,
	CONSTRAINT `fk_note_search_user_id_collection_id_notes_user_id_collection_id_fk` FOREIGN KEY (`user_id`,`collection_id`) REFERENCES `notes`(`user_id`,`collection_id`) ON UPDATE CASCADE ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `note_search_note` ON `note_search` (`user_id`,`collection_id`);
--> statement-breakpoint
CREATE TRIGGER `note_search_insert` AFTER INSERT ON `note_search` BEGIN
  INSERT INTO `note_fts` (`rowid`, `note`) VALUES (new.`id`, new.`note`);
  INSERT INTO `note_cjk` (`rowid`, `note`)
  VALUES (new.`id`, search_words(new.`note`));
END;
--> statement-breakpoint
CREATE TRIGGER `note_search_delete` AFTER DELETE ON `note_search` BEGIN
  DELETE FROM `note_fts` WHERE `rowid` = old.`id`;
  DELETE FROM `note_cjk` WHERE `rowid` = old.`id`;
END;
--> statement-breakpoint
INSERT INTO `note_search` (`user_id`, `collection_id`, `note`)
SELECT `user_id`, `collection_id`, search_fold(`note`) FROM `notes`
WHERE search_fold(`note`) <> '';
--> statement-breakpoint
-- A note set, changed or cleared: its search row again, and the counts of
-- searches that read notes counted again (`library_version`), as the
-- triggers on `library` did. A row goes and comes back rather than
-- changing in place: the indexes take a document whole either way.
CREATE TRIGGER `notes_insert` AFTER INSERT ON `notes` BEGIN
  INSERT INTO `note_search` (`user_id`, `collection_id`, `note`)
  SELECT new.`user_id`, new.`collection_id`, search_fold(new.`note`)
  WHERE search_fold(new.`note`) <> '';
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `notes_update` AFTER UPDATE OF `note` ON `notes`
WHEN old.`note` IS NOT new.`note` BEGIN
  DELETE FROM `note_search`
  WHERE `user_id` = old.`user_id` AND `collection_id` = old.`collection_id`;
  INSERT INTO `note_search` (`user_id`, `collection_id`, `note`)
  SELECT new.`user_id`, new.`collection_id`, search_fold(new.`note`)
  WHERE search_fold(new.`note`) <> '';
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;
--> statement-breakpoint
-- The foreign key takes its search row with it; this does too where foreign
-- keys are off.
CREATE TRIGGER `notes_delete` AFTER DELETE ON `notes` BEGIN
  DELETE FROM `note_search`
  WHERE `user_id` = old.`user_id` AND `collection_id` = old.`collection_id`;
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;
--> statement-breakpoint
ALTER TABLE `library` DROP COLUMN `note`;
--> statement-breakpoint
ALTER TABLE `library` ADD `added_by` text;
--> statement-breakpoint
UPDATE `library` SET `added_by` = (SELECT `id` FROM `users` WHERE `role` = 'admin');
--> statement-breakpoint
ALTER TABLE `watches` ADD `user_id` text REFERENCES users(id) ON DELETE CASCADE;
--> statement-breakpoint
UPDATE `watches` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'admin');
--> statement-breakpoint
-- Tags: the rows that reference them, aside while the table is rebuilt.
CREATE TABLE `__collection_tags` AS SELECT * FROM `collection_tags`;
--> statement-breakpoint
CREATE TABLE `__new_tags` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	CONSTRAINT `fk_tags_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_tags` (`id`, `user_id`, `name`)
SELECT `id`, (SELECT `id` FROM `users` WHERE `role` = 'admin'), `name` FROM `tags`;
--> statement-breakpoint
DROP TABLE `tags`;
--> statement-breakpoint
ALTER TABLE `__new_tags` RENAME TO `tags`;
--> statement-breakpoint
CREATE UNIQUE INDEX `tags_user_name` ON `tags` (`user_id`,`name`);
--> statement-breakpoint
INSERT INTO `collection_tags` SELECT * FROM `__collection_tags`;
--> statement-breakpoint
DROP TABLE `__collection_tags`;
--> statement-breakpoint
-- Folders: likewise their watches, the updates those started, and counts.
CREATE TABLE `__folder_watches` AS SELECT * FROM `watches` WHERE `folder_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `__folder_watch_updates` AS
SELECT `id`, `watch_id` FROM `updates`
WHERE `watch_id` IN (SELECT `id` FROM `__folder_watches`);
--> statement-breakpoint
CREATE TABLE `__folder_counts` AS SELECT * FROM `folder_counts`;
--> statement-breakpoint
CREATE TABLE `__new_folders` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`query` text DEFAULT '' NOT NULL,
	`sort` text DEFAULT '' NOT NULL,
	`order` text DEFAULT '' NOT NULL,
	`tz` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_folders_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_folders` (`id`, `user_id`, `name`, `query`, `sort`, `order`, `tz`, `created_at`, `updated_at`)
SELECT `id`, (SELECT `id` FROM `users` WHERE `role` = 'admin'), `name`, `query`, `sort`, `order`, `tz`, `created_at`, `updated_at`
FROM `folders`;
--> statement-breakpoint
DROP TABLE `folders`;
--> statement-breakpoint
ALTER TABLE `__new_folders` RENAME TO `folders`;
--> statement-breakpoint
CREATE UNIQUE INDEX `folders_user_name` ON `folders` (`user_id`,`name`);
--> statement-breakpoint
INSERT INTO `watches` SELECT * FROM `__folder_watches`;
--> statement-breakpoint
UPDATE `updates`
SET `watch_id` = (SELECT `watch_id` FROM `__folder_watch_updates` u WHERE u.`id` = `updates`.`id`)
WHERE `id` IN (SELECT `id` FROM `__folder_watch_updates`);
--> statement-breakpoint
INSERT INTO `folder_counts` SELECT * FROM `__folder_counts`;
--> statement-breakpoint
DROP TABLE `__folder_watches`;
--> statement-breakpoint
DROP TABLE `__folder_watch_updates`;
--> statement-breakpoint
DROP TABLE `__folder_counts`;
--> statement-breakpoint
-- Who started each capture, request and update so far: the admin, the only
-- one who could.
ALTER TABLE `captures` ADD `user_id` text;
--> statement-breakpoint
UPDATE `captures` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'admin');
--> statement-breakpoint
ALTER TABLE `submissions` ADD `user_id` text;
--> statement-breakpoint
UPDATE `submissions` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'admin');
--> statement-breakpoint
ALTER TABLE `identity_requests` ADD `user_id` text;
--> statement-breakpoint
UPDATE `identity_requests` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'admin');
--> statement-breakpoint
ALTER TABLE `updates` ADD `user_id` text;
--> statement-breakpoint
UPDATE `updates` SET `user_id` = (SELECT `id` FROM `users` WHERE `role` = 'admin');
