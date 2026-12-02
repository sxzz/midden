import { readdirSync, readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import {
  captures,
  recordSummaries,
  revisions,
  submissions,
} from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'

/** Run the `dongtai_messages` migration again on the current schema. */
function migrate(c: CaptureContext) {
  const folder = new URL('../../drizzle/', import.meta.url)
  const name = readdirSync(folder).find((n) => n.endsWith('_dongtai_messages'))
  for (const statement of readFileSync(
    new URL(`${name}/migration.sql`, folder),
    'utf8',
  ).split('--> statement-breakpoint'))
    c.db.$client.exec(statement)
}

test('the dongtai_messages migration rewords stored messages, not content', () => {
  const c = testContext()
  const failed = submit(c, { url: 'https://x.com/x/status/1' })
  const partial = submit(c, { url: 'https://x.com/x/status/2' })
  const other = submit(c, { url: 'https://x.com/x/status/3' })
  const setError = (id: string, error: string) =>
    c.db.update(captures).set({ error }).where(eq(captures.id, id)).run()
  setError(failed.id, '帖子不存在或已删除')
  // Warnings of a capture that was not partial, joined into its error.
  setError(partial.id, '帖子获取中断：请求超时。；未能确认帖子媒体信息。')
  setError(other.id, '请求超时')
  c.db
    .update(submissions)
    .set({ relatedError: '采集账号无权访问该帖子' })
    .where(eq(submissions.id, failed.submissionId))
    .run()
  const text = '帖子获取中断：这是正文，不是警告。我发的帖子'
  const revision = (id: string, captureId: string, warnings: string[]) => ({
    id,
    collectionId: partial.collectionId,
    captureId,
    contentHash: id,
    payload: { text, text_kind: 'plain', warnings, adapter_version: '1' },
    contentBytes: 0,
  })
  c.db
    .insert(revisions)
    .values([
      revision('r1', partial.id, [
        '帖子获取中断。',
        '帖子获取中断：请求超时。',
        '锁推账号，采集账号无权查看帖子（未关注或请求未通过）',
        '部分资源类型不支持或资源数量超过限制',
      ]),
      revision('r2', other.id, ['请求超时']),
    ] as never)
    .run()
  c.db
    .insert(recordSummaries)
    .values([
      { id: 's1', stamp: 's', summary: { error: '无法获取该帖子' } },
      { id: 's2', stamp: 's', summary: { error: '', input: '我发的帖子' } },
    ])
    .run()

  migrate(c)

  const errors = Object.fromEntries(
    c.db
      .select({ id: captures.id, error: captures.error })
      .from(captures)
      .all()
      .map((row) => [row.id, row.error]),
  )
  expect(errors).toEqual({
    [failed.id]: '动态不存在或已删除',
    [partial.id]: '动态获取中断：请求超时。；未能确认动态媒体信息。',
    [other.id]: '请求超时',
  })
  expect(
    c.db
      .select({ relatedError: submissions.relatedError })
      .from(submissions)
      .where(eq(submissions.id, failed.submissionId))
      .get(),
  ).toEqual({ relatedError: '采集账号无权访问该动态' })
  const payloads = c.db
    .select({ id: revisions.id, payload: revisions.payload })
    .from(revisions)
    .all()
  // The text keeps its words; only the warnings change.
  expect(payloads).toEqual([
    {
      id: 'r1',
      payload: {
        text,
        text_kind: 'plain',
        warnings: [
          '动态获取中断。',
          '动态获取中断：请求超时。',
          '私密账号，采集账号无权查看动态（未关注或请求未通过）',
          '部分资源类型不支持或资源数量超过限制',
        ],
        adapter_version: '1',
      },
    },
    {
      id: 'r2',
      payload: {
        text,
        text_kind: 'plain',
        warnings: ['请求超时'],
        adapter_version: '1',
      },
    },
  ])
  // The summary that showed an old message is counted again.
  expect(
    c.db
      .select({ id: recordSummaries.id })
      .from(recordSummaries)
      .all()
      .map((row) => row.id),
  ).toEqual(['s2'])
})
