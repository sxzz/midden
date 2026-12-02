-- The UI now calls a platform's content 动态, not 帖子. Reword the stored
-- messages that said 帖子 (errors, reasons and capture warnings), each by
-- its exact text as the server wrote it. Content (post text, bios) is left
-- as it is. Only needed once on existing data: delete this folder (and
-- `src/capture/dongtai-messages.test.ts`) after it has run in production.
CREATE TEMP TABLE `message_text` (`n` integer PRIMARY KEY, `old` text NOT NULL, `new` text NOT NULL);
--> statement-breakpoint
INSERT INTO `message_text` (`old`, `new`) VALUES
  ('采集账号无权访问该帖子', '采集账号无权访问该动态'),
  ('无法获取该帖子', '无法获取该动态'),
  ('帖子不存在或已删除', '动态不存在或已删除'),
  ('平台返回的帖子数据无效', '平台返回的动态数据无效'),
  ('无法确认帖子作者', '无法确认动态作者'),
  ('帖子没有可保存的正文或媒体', '动态没有可保存的正文或媒体'),
  ('公共来源无法保存受保护的帖子', '公共来源无法保存受保护的动态'),
  ('帖子受保护，需添加有访问权限的采集账号。', '动态受保护，需添加有访问权限的采集账号。'),
  ('未能确认帖子媒体信息。', '未能确认动态媒体信息。'),
  -- 「帖子获取中断。」 and 「帖子获取中断：<reason>。」
  ('帖子获取中断', '动态获取中断'),
  ('锁推账号，采集账号无权查看帖子（未关注或请求未通过）', '私密账号，采集账号无权查看动态（未关注或请求未通过）'),
  ('没有更多帖子了', '没有更多动态了'),
  ('没有更早的帖子', '没有更早的动态'),
  ('文章链接无法直接采集，请提交发布文章的帖子链接', '文章链接无法直接采集，请提交发布文章的动态链接'),
  ('不支持的 Telegram 链接：只支持频道和频道帖子的链接', '不支持的 Telegram 链接：只支持频道和频道动态的链接'),
  ('Telegram 帖子无效', 'Telegram 动态无效'),
  ('Telegram 上已没有这个文件（帖子被修改或删除）', 'Telegram 上已没有这个文件（动态被修改或删除）'),
  ('Instagram 返回了另一条帖子', 'Instagram 返回了另一条动态'),
  ('这条消息不是帖子（是频道的系统通知）', '这条消息不是动态（是频道的系统通知）');
--> statement-breakpoint
-- Error columns hold only messages, several warnings joined with 「；」 at
-- most, so each message is replaced wherever it appears (in `n` order).
UPDATE `captures` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `captures`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `submissions` SET `related_error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `submissions`.`related_error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `related_error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `identity_requests` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `identity_requests`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `updates` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `updates`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `watches` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `watches`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `relation_fetches` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `relation_fetches`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `jobs` SET `last_error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `jobs`.`last_error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `last_error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `assets` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `assets`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
UPDATE `blob_thumbnails` SET `error` = (
  WITH RECURSIVE f(n, v) AS (SELECT 0, `blob_thumbnails`.`error` UNION ALL SELECT m.n, replace(f.v, m.old, m.new) FROM f JOIN `message_text` m ON m.n = f.n + 1)
  SELECT v FROM f ORDER BY n DESC LIMIT 1
) WHERE `error` LIKE '%帖子%';
--> statement-breakpoint
-- A payload also holds the post's own text, so only its `warnings` change: a
-- warning that starts with a message gets the new one in its place. The
-- rest of the JSON comes out byte for byte (checked on the development copy).
UPDATE `revisions` SET `payload` = json_set(`payload`, '$.warnings', json((
  SELECT json_group_array(v) FROM (
    SELECT coalesce((SELECT m.new || substr(w.value, length(m.old) + 1) FROM `message_text` m WHERE substr(w.value, 1, length(m.old)) = m.old), w.value) AS v
    FROM json_each(`revisions`.`payload`, '$.warnings') w ORDER BY w.key
  )
))) WHERE EXISTS (
  SELECT 1 FROM json_each(`revisions`.`payload`, '$.warnings') w, `message_text` m
  WHERE substr(w.value, 1, length(m.old)) = m.old
);
--> statement-breakpoint
UPDATE `capture_staging` SET `payload` = json_set(`payload`, '$.warnings', json((
  SELECT json_group_array(v) FROM (
    SELECT coalesce((SELECT m.new || substr(w.value, length(m.old) + 1) FROM `message_text` m WHERE substr(w.value, 1, length(m.old)) = m.old), w.value) AS v
    FROM json_each(`capture_staging`.`payload`, '$.warnings') w ORDER BY w.key
  )
))) WHERE EXISTS (
  SELECT 1 FROM json_each(`capture_staging`.`payload`, '$.warnings') w, `message_text` m
  WHERE substr(w.value, 1, length(m.old)) = m.old
);
--> statement-breakpoint
-- A finished record's summary keeps the messages it showed; the next read or
-- the worker's sweep counts it again from the rows above.
DELETE FROM `record_summaries`
WHERE EXISTS (SELECT 1 FROM `message_text` m WHERE instr(`summary`, m.old) > 0);
--> statement-breakpoint
DROP TABLE `message_text`;
