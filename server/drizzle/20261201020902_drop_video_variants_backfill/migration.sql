-- The one-off video variants backfill is done on prod: its progress goes.
DELETE FROM `settings` WHERE `key` = 'video_variants_backfill';
