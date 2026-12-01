-- Keep whether any revision of any saved collection has a `reposted` edge
-- into each catalog row's root entity, so post-type filters and counts do
-- not recompute that set on every read (`library/catalog.ts`). Filled in
-- one pass before creating the index and adding the column to the
-- `library_version` trigger.
ALTER TABLE `catalog` ADD `reposted` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `catalog` SET `reposted` = 1
WHERE `root_entity_id` IN (
  SELECT version.`entity_id`
  FROM `entity_relations` edge
  JOIN `revision_entities` target
    ON target.`revision_id` = edge.`revision_id`
   AND target.`entity_key` = edge.`target_key`
  JOIN `entity_versions` version
    ON version.`id` = target.`entity_version_id`
  JOIN `revisions` owner
    ON owner.`id` = edge.`revision_id`
  JOIN `library` saved
    ON saved.`collection_id` = owner.`collection_id`
  WHERE edge.`kind` = 'reposted'
);--> statement-breakpoint
CREATE INDEX `catalog_post_type` ON `catalog` (`reposted`,`quotes`,`root_kind`,`collection_id`);--> statement-breakpoint
DROP TRIGGER `library_version_catalog_update`;--> statement-breakpoint
CREATE TRIGGER `library_version_catalog_update` AFTER UPDATE OF `revision_id`, `revision_at`, `root_entity_id`, `root_kind`, `author_entity_id`, `author_name`, `subject_entity_id`, `subject_protected`, `has_media`, `has_image`, `has_video`, `has_sensitive`, `quotes`, `reposted`, `search_name`, `search_text`, `search_quoted`, `search_extra` ON `catalog` BEGIN
  UPDATE `library_version` SET `n` = `n` + 1 WHERE `id` = 1;
END;
