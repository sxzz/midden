CREATE TABLE `telegram_preview_chats` (
	`chat_id` text PRIMARY KEY,
	`title` text NOT NULL,
	`username` text,
	`hidden` integer DEFAULT false NOT NULL,
	`added_at` integer NOT NULL
);
