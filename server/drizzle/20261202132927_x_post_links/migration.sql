-- X posts are linked as `x.com/x/status/<id>` now, not `x.com/i/web/status/<id>`
-- (`platforms/x/links.ts`). Collections are found by their external id, not
-- their link, so only the links change. `substr` from 28 drops the 27
-- characters of `https://x.com/i/web/status/`.
UPDATE `collections`
SET `url` = 'https://x.com/x/status/' || substr(`url`, 28)
WHERE `platform` = 'x' AND `kind` = 'post'
  AND `url` LIKE 'https://x.com/i/web/status/%';
--> statement-breakpoint
-- A skipped update item names its collection by the link it had.
UPDATE `update_skips`
SET `url` = 'https://x.com/x/status/' || substr(`url`, 28)
WHERE `url` LIKE 'https://x.com/i/web/status/%';
--> statement-breakpoint
-- What a fetch listed: a record's total counts these links, so one written
-- before and one after would count a post twice. Each link is a JSON string
-- of its own, so the quote before it matches only whole links.
UPDATE `capture_targets`
SET `targets` = replace(`targets`, '"https://x.com/i/web/status/', '"https://x.com/x/status/')
WHERE `targets` LIKE '%"https://x.com/i/web/status/%';
--> statement-breakpoint
-- A request's input, which for a listed post is the link it was listed by.
UPDATE `submissions`
SET `input` = 'https://x.com/x/status/' || substr(`input`, 28)
WHERE `input` LIKE 'https://x.com/i/web/status/%';
--> statement-breakpoint
-- A finished record's summary keeps its collection's link; the next read or
-- the worker's sweep counts these again with the new one.
DELETE FROM `record_summaries`
WHERE json_extract(`summary`, '$.url') LIKE 'https://x.com/i/web/status/%';
