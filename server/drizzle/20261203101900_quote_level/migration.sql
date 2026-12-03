-- How deep in a post's chain of quotes a reference is (capture follows
-- quotes of quotes up to the deepest card the web nests). Rows before it
-- are off any chain.
ALTER TABLE `submissions` ADD `quote_level` integer DEFAULT 0 NOT NULL;
