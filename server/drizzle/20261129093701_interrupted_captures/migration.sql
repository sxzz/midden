ALTER TABLE `captures` ADD `interrupted` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Captures from before the column whose X timeline was interrupted: their
-- revision says so in its warning (`platforms/x/profile.ts`), only here
-- read as text, once.
UPDATE `captures` SET `interrupted` = 1
WHERE `state` = 'partial' AND EXISTS (
  SELECT 1 FROM `revisions` r, json_each(r.`payload`, '$.warnings') w
  WHERE r.`id` = `captures`.`revision_id` AND w.`value` LIKE '帖子获取中断%');
--> statement-breakpoint
-- An update's item now stands for its collection among its members, before
-- another capture of it on a profile's page, and an interrupted item can be
-- retried (`capture/progress.ts`): the worker keeps every update's progress
-- again from the sources.
DELETE FROM `update_progress`;
