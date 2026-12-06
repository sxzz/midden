import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { assets, captures, jobs, settings } from '#db/schema.ts'
import { RANK } from '#jobs/queue.ts'
import { externalThumbnail } from '#platforms/x/external.ts'
import { mediaFallbacks } from '#platforms/x/thumbnails.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { cacheKey, mediaKey } from './media-key.ts'
import { REPAIR_KEY, repairMediaUrls } from './media-url-repair.ts'
import { submit } from './submit.ts'
import type { Platform } from '#platforms/platform.ts'
import type { Resource } from '#platforms/protocol.ts'
import type { CaptureContext } from './context.ts'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

// An old banner (only its sizes served), one gone at every size, and a
// YouTube thumbnail as Atmosphere made it from a share link.
const OLD =
  'https://pbs.twimg.com/profile_banners/900000000000000404/1300000000'
const GONE =
  'https://pbs.twimg.com/profile_banners/900000000000000410/1300000000'
const YOUTUBE = 'https://img.youtube.com/vi/Fixture_V1d/maxresdefault.jpg'
const BROKEN =
  'https://img.youtube.com/vi/Fixture_V1d?si=Track1ng/maxresdefault.jpg'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const resource = (r: Partial<Resource>): Resource => ({
  kind: 'image',
  immutableKey: '',
  altText: '',
  sensitive: false,
  purpose: '',
  url: '',
  ...r,
})

/**
 * Posts `1`…, each with the resources `posts` gives it, captured as before
 * the fix: no fallbacks, the thumbnail's address as Atmosphere gave it.
 */
function setup(posts: Record<string, Resource[]>) {
  const requests: string[] = []
  const platform: Platform = fakePlatform({
    current: (req) => ({
      text: `post ${req.externalId}`,
      resources: posts[req.externalId]!,
      graph: postGraph(req.externalId, { text: 'x' }, undefined, {
        resourceIndices: posts[req.externalId]!.map((_, i) => i),
      }),
    }),
  })
  const c = testContext({
    platforms: [platform],
    handlers: captureHandlers,
    fetch: async (input) => {
      const url = String(input)
      requests.push(url)
      const served = url.startsWith(`${OLD}/`) || url === YOUTUBE
      return new Response(served ? JPEG : null, { status: served ? 200 : 404 })
    },
  })
  ctx = c
  c.queue.start()
  return { ctx: c, platform, requests }
}

async function capture(c: CaptureContext, id: string) {
  const job = submit(c, {
    userId: adminId(c.db),
    url: `https://fake.test/p/${id}`,
  })
  await c.queue.drain()
  return c.db.select().from(captures).where(eq(captures.id, job.id)).get()!
}

const assetsOf = (c: CaptureContext, captureId: string) =>
  c.db
    .select({
      purpose: assets.purpose,
      state: assets.state,
      sourceUrl: assets.sourceUrl,
      mediaKey: assets.mediaKey,
      cacheKey: assets.cacheKey,
    })
    .from(assets)
    .where(eq(assets.captureId, captureId))
    .orderBy(assets.position)
    .all()

const banner = (url: string) =>
  resource({ url, purpose: 'banner', immutableKey: `x:banner:${url}` })

test('failed old banners and broken YouTube thumbnails download again, and their captures settle', async () => {
  const { ctx, platform, requests } = setup({
    '1': [banner(OLD), externalThumbnail(BROKEN)],
    '2': [banner(GONE)],
    // Nothing to repair: an image gone for good stays failed, untouched.
    '3': [resource({ url: 'https://m.test/gone.jpg' })],
  })
  const one = await capture(ctx, '1')
  const two = await capture(ctx, '2')
  const three = await capture(ctx, '3')
  for (const c of [one, two, three]) expect(c.state).toBe('partial')
  const before = assetsOf(ctx, one.id)

  // The fixed download falls back for banners.
  platform.mediaFallbacks = mediaFallbacks
  requests.length = 0
  expect(repairMediaUrls(ctx)).toEqual({
    banners: 2,
    thumbnails: 1,
    captures: 2,
    skipped: 0,
    waiting: 0,
  })
  expect(
    ctx.db
      .select({ updateId: jobs.updateId, priority: jobs.priority })
      .from(jobs)
      .where(eq(jobs.type, 'download'))
      .all(),
  ).toEqual(
    Array.from({ length: 3 }, () => ({
      updateId: null,
      priority: RANK.maintenance,
    })),
  )
  await ctx.queue.drain()

  // The old banner is its 2:1 size, under the banner's own key; the
  // thumbnail has the repaired address and the keys a capture gives it.
  const fixed = externalThumbnail(YOUTUBE)
  const key = mediaKey('fake', fixed)
  expect(assetsOf(ctx, one.id)).toEqual([
    { ...before[0], state: 'ready', sourceUrl: `${OLD}/ipad_retina` },
    {
      ...before[1],
      state: 'ready',
      sourceUrl: YOUTUBE,
      mediaKey: key,
      cacheKey: cacheKey('fake', fixed, key),
    },
  ])
  expect(
    ctx.db.select().from(captures).where(eq(captures.id, one.id)).get()!.state,
  ).toBe('complete')
  // Gone at every size: tried once more, failed again.
  expect(assetsOf(ctx, two.id)).toMatchObject([{ state: 'failed' }])
  expect(
    ctx.db.select().from(captures).where(eq(captures.id, two.id)).get()!.state,
  ).toBe('partial')
  expect(requests).not.toContain('https://m.test/gone.jpg')
  expect(requests).not.toContain(BROKEN)

  // Done, once.
  expect(
    ctx.db.select().from(settings).where(eq(settings.key, REPAIR_KEY)).get(),
  ).toBeDefined()
  expect(repairMediaUrls(ctx)).toBeUndefined()

  // A later capture of the post reuses both files.
  requests.length = 0
  const again = await capture(ctx, '1')
  expect(again.state).toBe('complete')
  expect(requests.filter((url) => !url.endsWith('600x200'))).toEqual([])
})

test('media of a capture downloading again wait for it to settle', async () => {
  const { ctx, platform } = setup({ '1': [banner(OLD)] })
  const one = await capture(ctx, '1')
  platform.mediaFallbacks = mediaFallbacks
  ctx.db
    .update(captures)
    .set({ state: 'downloading' })
    .where(eq(captures.id, one.id))
    .run()
  expect(repairMediaUrls(ctx)).toMatchObject({ banners: 0, waiting: 1 })
  expect(
    ctx.db.select().from(jobs).where(eq(jobs.type, 'download')).all(),
  ).toEqual([])
  expect(
    ctx.db.select().from(settings).where(eq(settings.key, REPAIR_KEY)).get(),
  ).toBeUndefined()

  ctx.db
    .update(captures)
    .set({ state: 'partial' })
    .where(eq(captures.id, one.id))
    .run()
  expect(repairMediaUrls(ctx)).toMatchObject({ banners: 1, waiting: 0 })
  await ctx.queue.drain()
  expect(assetsOf(ctx, one.id)).toMatchObject([
    { state: 'ready', sourceUrl: `${OLD}/ipad_retina` },
  ])
})
