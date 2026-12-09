-- Facts about an account (suspended, gone) are now kept once per account in
-- `account_states`, keyed by its entity; `collection_states` and
-- `collections.source_state` keep only a post's own deletion. What each
-- collection shows is worked out when read (`library/source-states.ts`).
--
-- Move what collections kept of their accounts: every row of a profile, and
-- a post's `suspended` (its author's), including the copies the retired
-- `account_suspensions` backfill made. A post's row goes to its author, the
-- catalog's subject; a post never read names none, and keeps its row (the
-- app moves it once a read names the author). Rows of one account become
-- one: those in force by state (the earliest start, the
-- first confirmation, the latest sighting, the profile as the collection a
-- re-check reads), ended ones by state and start, waiting ones by state
-- (keeping the id a re-check job refers to) unless that state is in force.
--
-- A profile never read has no entity yet: one is made, as a capture now
-- makes it when it finds the account gone or suspended.
INSERT OR IGNORE INTO `entities` (`id`, `platform`, `kind`, `external_id`)
SELECT
  -- A UUIDv7 of now, as `newId` makes.
  substr(t, 1, 8) || '-' || substr(t, 9, 4) || '-7'
    || substr(lower(hex(randomblob(2))), 1, 3) || '-'
    || substr('89ab', 1 + abs(random() % 4), 1)
    || substr(lower(hex(randomblob(2))), 1, 3) || '-'
    || lower(hex(randomblob(6))),
  c.`platform`, c.`platform` || '.profile', c.`external_id`
FROM `collections` c,
  (SELECT printf('%012x', CAST(unixepoch('subsec') * 1000 AS INTEGER)) AS t)
WHERE c.`kind` = 'profile'
  AND c.`id` IN (SELECT `collection_id` FROM `collection_states`);--> statement-breakpoint
CREATE TEMP TABLE `moving` AS
SELECT s.`id`, s.`collection_id`, s.`state`, s.`since`, s.`confirmed_at`,
  s.`seen_at`, s.`ended_at`, c.`kind` = 'profile' AS `profile`,
  CASE WHEN c.`kind` = 'profile'
    THEN (SELECT e.`id` FROM `entities` e WHERE e.`platform` = c.`platform`
      AND e.`kind` = c.`platform` || '.profile'
      AND e.`external_id` = c.`external_id`)
    ELSE (SELECT k.`subject_entity_id` FROM `catalog` k
      WHERE k.`collection_id` = c.`id`) END AS `entity_id`
FROM `collection_states` s
JOIN `collections` c ON c.`id` = s.`collection_id`
WHERE c.`kind` = 'profile' OR s.`state` = 'suspended';--> statement-breakpoint
DELETE FROM temp.`moving`
WHERE `entity_id` IS NULL AND NOT `profile`;--> statement-breakpoint
INSERT INTO `account_states`
  (`id`, `entity_id`, `collection_id`, `state`, `since`, `confirmed_at`,
    `seen_at`, `ended_at`)
SELECT min(`id`), `entity_id`,
  coalesce(max(CASE WHEN `profile` THEN `collection_id` END),
    min(`collection_id`)),
  `state`, min(`since`), min(`confirmed_at`), max(`seen_at`), NULL
FROM temp.`moving`
WHERE `entity_id` IS NOT NULL AND `confirmed_at` IS NOT NULL
  AND `ended_at` IS NULL
GROUP BY `entity_id`, `state`;--> statement-breakpoint
INSERT INTO `account_states`
  (`id`, `entity_id`, `collection_id`, `state`, `since`, `confirmed_at`,
    `seen_at`, `ended_at`)
SELECT min(`id`), `entity_id`,
  coalesce(max(CASE WHEN `profile` THEN `collection_id` END),
    min(`collection_id`)),
  `state`, `since`, min(`confirmed_at`), max(`seen_at`), max(`ended_at`)
FROM temp.`moving`
WHERE `entity_id` IS NOT NULL AND `confirmed_at` IS NOT NULL
  AND `ended_at` IS NOT NULL
GROUP BY `entity_id`, `state`, `since`;--> statement-breakpoint
INSERT INTO `account_states`
  (`id`, `entity_id`, `collection_id`, `state`, `since`, `confirmed_at`,
    `seen_at`, `ended_at`)
SELECT min(m.`id`), m.`entity_id`,
  coalesce(max(CASE WHEN m.`profile` THEN m.`collection_id` END),
    min(m.`collection_id`)),
  m.`state`, min(m.`since`), NULL, max(m.`seen_at`), NULL
FROM temp.`moving` m
WHERE m.`entity_id` IS NOT NULL AND m.`confirmed_at` IS NULL
  AND m.`ended_at` IS NULL
  AND NOT EXISTS (SELECT 1 FROM `account_states` a
    WHERE a.`entity_id` = m.`entity_id` AND a.`state` = m.`state`
      AND a.`confirmed_at` IS NOT NULL AND a.`ended_at` IS NULL)
GROUP BY m.`entity_id`, m.`state`;--> statement-breakpoint
-- Two states in force for one account (its profile and a post saw
-- different ones): the later one holds, the earlier ended when it began.
UPDATE `account_states` SET `ended_at` = (
  SELECT min(n.`since`) FROM `account_states` n
  WHERE n.`entity_id` = `account_states`.`entity_id`
    AND n.`confirmed_at` IS NOT NULL AND n.`ended_at` IS NULL
    AND n.`since` > `account_states`.`since`)
WHERE `confirmed_at` IS NOT NULL AND `ended_at` IS NULL
  AND `id` IN (SELECT `id` FROM temp.`moving`);--> statement-breakpoint
DELETE FROM `collection_states`
WHERE `id` IN (SELECT `id` FROM temp.`moving`);--> statement-breakpoint
UPDATE `collections` SET `source_state` = NULL, `source_state_at` = NULL
WHERE `source_state` IS NOT NULL
  AND (`kind` = 'profile' OR (`source_state` = 'suspended'
    AND `id` IN (SELECT `collection_id` FROM temp.`moving`)));--> statement-breakpoint
DROP TABLE temp.`moving`;
