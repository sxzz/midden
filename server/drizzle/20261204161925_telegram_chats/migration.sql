CREATE TABLE `telegram_chats` (
	`bot_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`username` text,
	`can_post` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `telegram_chats_pk` PRIMARY KEY(`bot_id`, `chat_id`)
);
