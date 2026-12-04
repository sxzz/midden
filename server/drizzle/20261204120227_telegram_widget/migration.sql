-- A paging capture's progress in a private chat is a widget panel; this
-- says whether the delivery's message is one (null: not tried yet).
ALTER TABLE `telegram_deliveries` ADD `widget` integer;