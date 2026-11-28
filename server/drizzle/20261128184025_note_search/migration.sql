-- The admin's notes, folded, for search (`library/search.ts`): only the
-- admin's searches read them, so they have indexes of their own rather than
-- a column in the catalog's (in one index, bm25 would count a note's length
-- in a viewer's ranking, and the fuzzy tier's term counts would include
-- notes). Indexed like the catalog's columns (`library/search-text.ts`):
-- trigrams, and CJK characters and pairs as words.
CREATE TABLE `note_search` (
	`id` integer PRIMARY KEY,
	`collection_id` text NOT NULL UNIQUE,
	`note` text NOT NULL,
	CONSTRAINT `fk_note_search_collection_id_library_collection_id_fk` FOREIGN KEY (`collection_id`) REFERENCES `library`(`collection_id`) ON UPDATE CASCADE ON DELETE CASCADE
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `note_fts` USING fts5(
  `note`, tokenize = 'trigram', content = '', contentless_delete = 1
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `note_cjk` USING fts5(
  `note`, tokenize = 'unicode61 remove_diacritics 0', detail = 'column',
  content = '', contentless_delete = 1
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `note_fts_terms` USING fts5vocab(`note_fts`, 'row');
--> statement-breakpoint
CREATE VIRTUAL TABLE `note_cjk_terms` USING fts5vocab(`note_cjk`, 'row');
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
-- The notes there are now, each a row and its index entries.
INSERT INTO `note_search` (`collection_id`, `note`)
SELECT `collection_id`, search_fold(`note`) FROM `library`
WHERE `note` <> '' AND search_fold(`note`) <> '';
--> statement-breakpoint
-- A note set, changed or cleared: its row again, and the admin's counts of
-- searches that read notes counted again (`library_version`, which a note
-- did not move before). Its row goes and comes back rather than changing in
-- place: the indexes take a document whole either way.
CREATE TRIGGER `library_note_insert` AFTER INSERT ON `library`
WHEN new.`note` <> '' BEGIN
  INSERT INTO `note_search` (`collection_id`, `note`)
  SELECT new.`collection_id`, search_fold(new.`note`)
  WHERE search_fold(new.`note`) <> '';
END;
--> statement-breakpoint
CREATE TRIGGER `library_note_update` AFTER UPDATE OF `note` ON `library`
WHEN old.`note` IS NOT new.`note` BEGIN
  DELETE FROM `note_search` WHERE `collection_id` = old.`collection_id`;
  INSERT INTO `note_search` (`collection_id`, `note`)
  SELECT new.`collection_id`, search_fold(new.`note`)
  WHERE search_fold(new.`note`) <> '';
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;
--> statement-breakpoint
-- The foreign key takes its row with the library's; this does too where
-- foreign keys are off.
CREATE TRIGGER `library_note_delete` AFTER DELETE ON `library`
WHEN old.`note` <> '' BEGIN
  DELETE FROM `note_search` WHERE `collection_id` = old.`collection_id`;
END;
