-- The one-off listed media backfill is done on prod: its progress goes.
DELETE FROM `settings` WHERE `key` = 'listed_media_backfill';
