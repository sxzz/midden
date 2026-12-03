import { asc, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { assets, captures } from '#db/schema.ts'
import { getCollection } from '#library/read.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { jpegOf } from '#testing/images.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { recordDetail } from './records.ts'
import { submit } from './submit.ts'
import type { Resource } from '#platforms/protocol.ts'
import type { CaptureContext } from './context.ts'

// Media the platform lists but says it cannot be had (X: deleted by its
// author): an entry marked so, never downloaded, and no failure.

const PHOTO = jpegOf(64, 48, 'photo')

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const image = (key: string, extra: Partial<Resource> = {}): Resource => ({
  kind: 'image',
  url: `https://m.test/${key}.jpg`,
  immutableKey: key,
  altText: '',
  sensitive: false,
  purpose: '',
  ...extra,
})

function setup(posts: Record<string, { text: string; resources: Resource[] }>) {
  const requests: string[] = []
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: (req) => {
          const post = posts[req.externalId]!
          return {
            text: post.text,
            resources: post.resources,
            graph: postGraph(req.externalId, { text: post.text }, undefined, {
              resourceIndices: post.resources.map((_, i) => i),
            }),
          }
        },
      }),
    ],
    handlers: captureHandlers,
    fetch: (input) => {
      requests.push(String(input))
      return Promise.resolve(new Response(PHOTO))
    },
  })
  ctx.queue.start()
  return { ctx, requests }
}

async function capture(ctx: CaptureContext, id: string) {
  const job = submit(ctx, {
    userId: adminId(ctx.db),
    url: `https://fake.test/p/${id}`,
  })
  await ctx.queue.drain()
  return job
}

const states = (ctx: CaptureContext, captureId: string) =>
  ctx.db
    .select({ state: assets.state, error: assets.error })
    .from(assets)
    .where(eq(assets.captureId, captureId))
    .orderBy(asc(assets.position))
    .all()

describe('media the platform says cannot be had', () => {
  test('is kept as an entry, never downloaded, and the capture is complete', async () => {
    const { ctx, requests } = setup({
      1: {
        text: 'post',
        resources: [
          image('a'),
          image('b', { unavailable: { reason: 'Deleted' } }),
        ],
      },
    })
    const job = await capture(ctx, '1')
    expect(requests).toEqual(['https://m.test/a.jpg'])
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'complete' })
    expect(states(ctx, job.id)).toEqual([
      { state: 'ready', error: '' },
      { state: 'unavailable', error: 'Deleted' },
    ])
    const [ready, gone] = getCollection(ctx, job.collectionId).assets
    expect(ready).toMatchObject({ state: 'ready' })
    expect(gone).toMatchObject({
      state: 'unavailable',
      unavailable_reason: 'Deleted',
    })
    // Nothing to show it from: X's CDN has no file either.
    expect(gone).not.toHaveProperty('platform')
    expect(gone).not.toHaveProperty('error')
    // The record counts what there was to save.
    expect(recordDetail(ctx.db, job.submissionId).media).toEqual({
      total: 1,
      ready: 1,
      failed: 0,
    })
  })

  test('a post of unavailable media alone is saved, and has no media to filter by', async () => {
    const { ctx, requests } = setup({
      2: { text: '', resources: [image('c', { unavailable: { reason: '' } })] },
    })
    const job = await capture(ctx, '2')
    expect(requests).toEqual([])
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'complete' })
    const row = ctx.db.get<{ has_media: number; has_image: number }>(
      sql`SELECT has_media, has_image FROM catalog WHERE collection_id = ${job.collectionId}`,
    )
    expect(row).toEqual({ has_media: 0, has_image: 0 })
  })

  test('stays unavailable for a capture whose source cannot tell', async () => {
    const { ctx, requests } = setup({
      3: {
        text: 'by account',
        resources: [image('d', { unavailable: { reason: 'Deleted' } })],
      },
      // The public path lists the same media with no word on it.
      4: { text: 'by the public API', resources: [image('d')] },
    })
    await capture(ctx, '3')
    const job = await capture(ctx, '4')
    expect(requests).toEqual([])
    expect(states(ctx, job.id)).toEqual([
      { state: 'unavailable', error: 'Deleted' },
    ])
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'complete' })
  })
})
