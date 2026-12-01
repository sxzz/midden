import { Buffer } from 'node:buffer'
import { eq, sql } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import {
  assets,
  captures,
  collections,
  jobs,
  revisions,
  settings,
} from '#db/schema.ts'
import { RANK } from '#jobs/queue.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, fakeProfile } from '#testing/fake-platform.ts'
import { JPEG } from '#testing/library.ts'
import { captureHandlers } from './handlers.ts'
import { BACKFILL_KEY, backfillListedMedia } from './listed-media-backfill.ts'
import { LISTED_MEDIA, storeListed } from './relation-store.ts'
import type { CaptureContext } from './context.ts'
import type { Payload } from './payload.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/**
 * Accounts saved from a list the way they were before their images were
 * downloaded: a partial capture, its version incomplete, its avatar failed
 * with LISTED_MEDIA at the list's address. Each `[id, avatar]` pair; the
 * platform takes `_normal` off an avatar, as X does.
 */
function setup(accounts: [string, string][]) {
  const requests: string[] = []
  const platform = fakePlatform(
    { current: () => ({}) },
    { current: () => ({ accounts: [], nextCursor: '' }) },
  )
  platform.relations!.listedMedia = (resource) => {
    const url = resource.url.replace('_normal', '')
    return { ...resource, url, immutableKey: `fake:avatar:${url}` }
  }
  const c = testContext({
    platforms: [platform],
    handlers: captureHandlers,
    fetch: async (input) => {
      requests.push(String(input))
      return new Response(Buffer.concat([JPEG, Buffer.from(String(input))]))
    },
  })
  ctx = c
  c.db.transaction((tx) =>
    storeListed(
      c,
      tx,
      platform,
      accounts.map(([id, avatar]) =>
        fakeProfile(id, { name: `Name ${id}` }, { avatar }),
      ),
      { adapterId: 'fake', providerId: 'public', connectionId: null },
      new Date(),
    ),
  )
  // Back to how lists stored them before.
  c.db.delete(jobs).run()
  c.db.run(sql`UPDATE assets SET state = 'failed', error = ${LISTED_MEDIA},
    media_key = '', cache_key = '', thumbnail_url = NULL, blob_id = NULL,
    source_url = replace(source_url, '.jpg', '_normal.jpg')`)
  c.db.run(sql`UPDATE captures SET state = 'partial'`)
  for (const row of c.db.select().from(revisions).all())
    c.db
      .update(revisions)
      .set({ payload: { ...(row.payload as Payload), incomplete: true } })
      .where(eq(revisions.id, row.id))
      .run()
  c.queue.start()
  return { ctx: c, requests }
}

const stateOf = (c: CaptureContext, externalId: string) => {
  const collection = c.db
    .select()
    .from(collections)
    .where(eq(collections.externalId, externalId))
    .get()!
  const capture = c.db
    .select()
    .from(captures)
    .where(eq(captures.collectionId, collection.id))
    .get()!
  return {
    capture: capture.state,
    payload: c.db
      .select()
      .from(revisions)
      .where(eq(revisions.captureId, capture.id))
      .get()!.payload as Payload,
    assets: c.db
      .select({
        state: assets.state,
        error: assets.error,
        sourceUrl: assets.sourceUrl,
      })
      .from(assets)
      .where(eq(assets.captureId, capture.id))
      .all(),
  }
}

test('listed images saved before are downloaded, a few at a time, and their captures complete', async () => {
  const { ctx, requests } = setup([
    ['1', 'https://m.test/a.jpg'],
    ['2', 'https://m.test/a.jpg'],
  ])
  expect(stateOf(ctx, '1')).toMatchObject({
    capture: 'partial',
    payload: { incomplete: true },
    assets: [{ state: 'failed', sourceUrl: 'https://m.test/a_normal.jpg' }],
  })

  // Not while the worker is busy.
  expect(await backfillListedMedia(ctx, () => false)).toBe(0)
  // Room for one download a pass: the first account only.
  expect(await backfillListedMedia(ctx, () => true, { walk: 1, room: 1 })).toBe(
    1,
  )
  expect(
    ctx.db
      .select({ updateId: jobs.updateId, priority: jobs.priority })
      .from(jobs)
      .all(),
  ).toEqual([{ updateId: null, priority: RANK.maintenance }])
  await ctx.queue.drain()
  expect(stateOf(ctx, '1')).toEqual({
    capture: 'complete',
    payload: expect.not.objectContaining({ incomplete: true }),
    assets: [{ state: 'ready', error: '', sourceUrl: 'https://m.test/a.jpg' }],
  })
  expect(stateOf(ctx, '2').capture).toBe('partial')

  // The second has the same image: stored already, nothing to download.
  await backfillListedMedia(ctx, () => true, { walk: 1, room: 1 })
  await ctx.queue.drain()
  expect(stateOf(ctx, '2')).toMatchObject({
    capture: 'complete',
    assets: [{ state: 'ready', sourceUrl: 'https://m.test/a.jpg' }],
  })
  expect(requests).toEqual(['https://m.test/a.jpg'])

  // Then it is done, and stays so.
  await backfillListedMedia(ctx, () => true, { walk: 1, room: 1 })
  expect(
    JSON.parse(
      ctx.db
        .select()
        .from(settings)
        .where(eq(settings.key, BACKFILL_KEY))
        .get()!.value,
    ),
  ).toMatchObject({ done: true })
  expect(await backfillListedMedia(ctx)).toBe(0)
})

test('a capture already downloading again is left to it', async () => {
  const { ctx } = setup([['1', 'https://m.test/a.jpg']])
  ctx.db.run(sql`UPDATE captures SET state = 'downloading'`)
  await backfillListedMedia(ctx)
  expect(ctx.db.select().from(jobs).all()).toEqual([])
  expect(stateOf(ctx, '1').assets).toMatchObject([{ state: 'failed' }])
})
