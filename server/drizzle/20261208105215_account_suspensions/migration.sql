-- A suspension is now the account's (`capture/account-state.ts`): its saved
-- profile and every saved post by it share it, with the earliest time any
-- of them was found suspended. Before, each collection kept only what its
-- own captures saw, so a post could say its author was suspended while the
-- profile, not captured since, said nothing (or another date). Give each
-- account's suspension to all its collections, as captures now do, except
-- a post deleted on its own, which stays deleted. An account one of whose
-- collections was read normally after the earliest suspension is left as
-- it is: it may be back, and its next capture tells.
--
-- Only for data that exists now: once it has run in production, delete
-- this folder and `src/capture/account-suspensions-migration.test.ts`, and
-- add its name to `RETIRED_MIGRATIONS` (`src/db/client.ts`).
CREATE TEMP TABLE `account_suspensions` AS
SELECT k.`subject_entity_id` AS `subject`, min(c.`source_state_at`) AS `since`
FROM `collections` c
JOIN `catalog` k ON k.`collection_id` = c.`id`
WHERE c.`source_state` = 'suspended' AND k.`subject_entity_id` IS NOT NULL
GROUP BY k.`subject_entity_id`;--> statement-breakpoint
DELETE FROM temp.`account_suspensions` WHERE EXISTS (
  SELECT 1 FROM `catalog` k
  JOIN `collections` c ON c.`id` = k.`collection_id`
  WHERE k.`subject_entity_id` = `account_suspensions`.`subject`
    AND c.`observed_at` > `account_suspensions`.`since`);--> statement-breakpoint
CREATE TEMP TABLE `account_members` AS
SELECT k.`collection_id` AS `id`, s.`since`
FROM temp.`account_suspensions` s
JOIN `catalog` k ON k.`subject_entity_id` = s.`subject`
JOIN `collections` c ON c.`id` = k.`collection_id`
WHERE k.`root_entity_id` = k.`subject_entity_id`
  OR c.`source_state` IS NOT 'deleted';--> statement-breakpoint
-- Answers still waiting that say otherwise go; a profile's account found
-- gone before is now found suspended.
DELETE FROM `collection_states`
WHERE `collection_id` IN (SELECT `id` FROM temp.`account_members`)
  AND `ended_at` IS NULL AND `confirmed_at` IS NULL
  AND `state` <> 'suspended';--> statement-breakpoint
UPDATE `collection_states` SET `ended_at` = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE `collection_id` IN (SELECT `id` FROM temp.`account_members`)
  AND `ended_at` IS NULL AND `confirmed_at` IS NOT NULL
  AND `state` <> 'suspended';--> statement-breakpoint
UPDATE `collection_states` SET `since` = m.`since`,
  `confirmed_at` = coalesce(`confirmed_at`, CAST(unixepoch('subsec') * 1000 AS INTEGER))
FROM temp.`account_members` m
WHERE `collection_states`.`collection_id` = m.`id`
  AND `ended_at` IS NULL AND `state` = 'suspended';--> statement-breakpoint
INSERT INTO `collection_states`
  (`id`, `collection_id`, `state`, `since`, `confirmed_at`, `seen_at`)
SELECT
  -- A UUIDv7 of now, as `newId` makes.
  substr(t, 1, 8) || '-' || substr(t, 9, 4) || '-7'
    || substr(lower(hex(randomblob(2))), 1, 3) || '-'
    || substr('89ab', 1 + abs(random() % 4), 1)
    || substr(lower(hex(randomblob(2))), 1, 3) || '-'
    || lower(hex(randomblob(6))),
  m.`id`, 'suspended', m.`since`, now, now
FROM temp.`account_members` m,
  (SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now,
    printf('%012x', CAST(unixepoch('subsec') * 1000 AS INTEGER)) AS t)
WHERE NOT EXISTS (
  SELECT 1 FROM `collection_states` s
  WHERE s.`collection_id` = m.`id` AND s.`ended_at` IS NULL
    AND s.`state` = 'suspended');--> statement-breakpoint
UPDATE `collections` SET `source_state` = 'suspended', `source_state_at` = m.`since`
FROM temp.`account_members` m
WHERE `collections`.`id` = m.`id`
  AND (`collections`.`source_state` IS NOT 'suspended'
    OR `collections`.`source_state_at` IS NOT m.`since`);--> statement-breakpoint
DROP TABLE temp.`account_members`;--> statement-breakpoint
DROP TABLE temp.`account_suspensions`;
