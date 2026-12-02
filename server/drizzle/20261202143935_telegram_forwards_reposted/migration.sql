-- A Telegram forward is a repost by itself now (`library/catalog.ts`,
-- `repostsItself`), but the posts captured before kept `catalog.reposted`
-- at 0 and would stay originals until captured again. Set it as the
-- catalog now derives it: the newest revision's root is a `telegram.post`
-- whose data has a `forwarded_from` object. Their graphs keep no link to
-- the forwarded post; a later capture adds it.
--
-- Only for data that exists now: once it has run in production, delete
-- this folder and `src/platforms/telegram/forwards-migration.test.ts`,
-- and add its name to `RETIRED_MIGRATIONS` (`src/db/client.ts`).
UPDATE `catalog` SET `reposted` = 1
WHERE `reposted` = 0 AND `root_kind` = 'telegram.post'
  AND EXISTS (
    SELECT 1 FROM `revision_entities` root
    JOIN `entity_versions` version ON version.`id` = root.`entity_version_id`
    WHERE root.`revision_id` = `catalog`.`revision_id` AND root.`is_root` = 1
      AND json_type(version.`data`, '$.forwarded_from') = 'object'
  );
