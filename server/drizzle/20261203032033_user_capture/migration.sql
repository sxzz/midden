-- Phase B, step 2 (docs/design/multi-user.md §10.12): users capture into
-- the shared pool. Phase A's viewers become users; each user may watch the
-- same account; jobs say whose they are (jobs queued before this are
-- nobody's, as maintenance is, and run as before); and indexes for one's
-- own records and `by:me`.
UPDATE `users` SET `role` = 'user' WHERE `role` = 'viewer';--> statement-breakpoint
ALTER TABLE `jobs` ADD `user_id` text;--> statement-breakpoint
DROP INDEX `watches_collection`;--> statement-breakpoint
CREATE INDEX `identity_requests_user_records` ON `identity_requests` (`user_id`,`created_at`,`id`) WHERE "identity_requests"."parent_submission" IS NULL AND "identity_requests"."input" <> '';--> statement-breakpoint
CREATE INDEX `library_added_by` ON `library` (`added_by`,`created_at`,`collection_id`);--> statement-breakpoint
CREATE INDEX `submissions_user_records` ON `submissions` (`user_id`,`created_at`,`id`) WHERE "submissions"."parent_submission" IS NULL AND "submissions"."input" <> '';--> statement-breakpoint
CREATE INDEX `updates_user_created` ON `updates` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `watches_collection` ON `watches` (`user_id`,`collection_id`);