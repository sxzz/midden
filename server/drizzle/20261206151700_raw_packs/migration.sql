CREATE TABLE `raw_pack_dirty` (
	`pack_id` integer PRIMARY KEY,
	`removed` integer NOT NULL,
	`since` integer NOT NULL,
	CONSTRAINT `fk_raw_pack_dirty_pack_id_raw_packs_id_fk` FOREIGN KEY (`pack_id`) REFERENCES `raw_packs`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `raw_packs` (
	`id` integer PRIMARY KEY,
	`key` text NOT NULL UNIQUE,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`entries` integer NOT NULL,
	`entry_bytes` integer NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`retired_at` integer
);
--> statement-breakpoint
ALTER TABLE `source_responses` ADD `pack_id` integer REFERENCES raw_packs(id);--> statement-breakpoint
ALTER TABLE `source_responses` ADD `pack_offset` integer;--> statement-breakpoint
ALTER TABLE `source_responses` ADD `pack_length` integer;--> statement-breakpoint
CREATE INDEX `source_responses_pack` ON `source_responses` (`pack_id`) WHERE "source_responses"."pack_id" IS NOT NULL;--> statement-breakpoint
-- Uploads were one job per capture; packs are queued by maintenance.
DELETE FROM `jobs` WHERE `type` = 'raw-upload';