-- `catalog.has_article` and `has_poll` (`has:article`, `has:poll`, the
-- media types `article` and `poll`) are new columns, 0 on every existing
-- row; new captures fill them (`library/catalog.ts`, `rootHas`). Set them
-- as the catalog now derives them, so posts saved before match without
-- being captured again: the newest revision's root is a post whose data
-- has an `article` or a `poll` object.
--
-- Only for data that exists now: once it has run in production, delete
-- this folder and `src/library/article-poll-migration.test.ts`, and add
-- its name to `RETIRED_MIGRATIONS` (`src/db/client.ts`).
UPDATE `catalog` SET
  `has_article` = json_type(root.`data`, '$.article') IS 'object',
  `has_poll` = json_type(root.`data`, '$.poll') IS 'object'
FROM (
  SELECT re.`revision_id`, version.`data`
  FROM `revision_entities` re
  JOIN `entity_versions` version ON version.`id` = re.`entity_version_id`
  WHERE re.`is_root` = 1
    AND (json_type(version.`data`, '$.article') = 'object'
      OR json_type(version.`data`, '$.poll') = 'object')
) root
WHERE root.`revision_id` = `catalog`.`revision_id`
  AND `catalog`.`root_kind` NOT LIKE '%.profile';
