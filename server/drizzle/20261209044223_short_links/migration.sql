CREATE TABLE `short_links` (
	`url` text PRIMARY KEY,
	`target` text NOT NULL,
	`added_at` integer NOT NULL
);
