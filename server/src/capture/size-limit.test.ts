import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  assets,
  blobs,
  blobThumbnails,
  captures,
  removedMedia,
} from '#db/schema.ts'
import { restoreMedia } from '#library/media-restore.ts'
import { getCollection } from '#library/read.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { jpegOf } from '#testing/images.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import {
  checkOptions,
  DEFAULT_OPTIONS,
  maxFileBytes,
  optionsJson,
  publicOptions,
  resolveOptions,
  storedOptions,
} from './options.ts'
import { submit } from './submit.ts'
import type { CaptureContext } from './context.ts'

const MB = 1024 * 1024
/** An MP4 header, padded to `bytes`. */
function mp4(bytes: number): Buffer {
  const file = Buffer.alloc(bytes, 7)
  Buffer.from([0, 0, 0, 0x18]).copy(file, 0)
  file.write('ftypmp42', 4, 'latin1')
  file.write('mp42isom', 16, 'latin1')
  return file
}
const BIG = mp4(2 * MB)
const POSTER = jpegOf(320, 180, 'poster')
const VIDEO = 'https://m.test/big.mp4'
const THUMB = 'https://m.test/big.jpg'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup(options: { stated?: boolean } = {}) {
  const requests: string[] = []
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: (req) => ({
          text: `post ${req.externalId}`,
          resources: [
            {
              kind: 'video',
              url: VIDEO,
              thumbnailUrl: THUMB,
              immutableKey: 'video-1',
              altText: '',
              sensitive: false,
              purpose: '',
              width: 1280,
              height: 720,
            },
          ],
          graph: postGraph(req.externalId, { text: 'x' }, undefined, {
            resourceIndices: [0],
          }),
        }),
      }),
    ],
    handlers: captureHandlers,
    fetch: async (input) => {
      const url = String(input)
      requests.push(url)
      if (url === THUMB) return new Response(POSTER)
      if (url !== VIDEO) return new Response(null, { status: 404 })
      return new Response(BIG, {
        headers:
          options.stated === false
            ? {}
            : { 'content-length': String(BIG.length) },
      })
    },
  })
  ctx.queue.start()
  return { ctx, requests }
}

async function capture(c: CaptureContext, id: string, maxFileMb?: number) {
  const job = submit(c, {
    userId: adminId(c.db),
    url: `https://fake.test/p/${id}`,
    refetch: true,
    ...(maxFileMb === undefined
      ? {}
      : { options: { ...DEFAULT_OPTIONS, maxFileMb } }),
  })
  await c.queue.drain()
  return c.db.select().from(captures).where(eq(captures.id, job.id)).get()!
}

describe('the option', () => {
  test('defaults to no limit, which is 0', () => {
    expect(resolveOptions().maxFileMb).toBe(0)
    expect(maxFileBytes(resolveOptions())).toBe(0)
    expect(resolveOptions({ max_file_mb: 500 }).maxFileMb).toBe(500)
    expect(maxFileBytes(resolveOptions({ max_file_mb: 500 }))).toBe(500 * MB)
    expect(optionsJson(resolveOptions({ max_file_mb: 2048 }))).toMatchObject({
      max_file_mb: 2048,
    })
  })

  test('options stored before it read as the default', () => {
    const { maxFileMb: _, ...old } = DEFAULT_OPTIONS
    expect(maxFileBytes(storedOptions(old))).toBe(0)
    expect(optionsJson(publicOptions(storedOptions(old))).max_file_mb).toBe(0)
  })

  test('refuses a limit that is no size', () => {
    for (const maxFileMb of [-1, 1.5, 20_000])
      expect(() => checkOptions({ ...DEFAULT_OPTIONS, maxFileMb })).toThrow()
  })
})

describe('file size limit', () => {
  test('a file over the limit keeps its thumbnail and size, and the capture is complete', async () => {
    const { ctx, requests } = setup()
    const done = await capture(ctx, '1', 1)
    expect(done.state).toBe('complete')
    expect(ctx.db.select().from(blobs).all()).toHaveLength(0)
    expect(ctx.db.select().from(assets).get()).toMatchObject({
      state: 'removed',
      blobId: null,
    })
    const mark = ctx.db.select().from(removedMedia).get()!
    expect(mark).toMatchObject({
      kind: 'video',
      reason: 'size',
      size: BIG.length,
      thumbnailMime: 'image/jpeg',
      thumbnailWidth: 320,
      thumbnailHeight: 180,
      restore: null,
    })
    expect(await ctx.blobs.stat(mark.thumbnailKey!)).toBe(POSTER.length)
    expect(requests).toEqual([VIDEO, THUMB])
    const [asset] = getCollection(ctx, done.collectionId).assets
    expect(asset).toMatchObject({
      state: 'removed',
      kind: 'video',
      oversize: true,
      source_size: BIG.length,
      thumbnail: true,
      width: 320,
      height: 180,
    })
    expect(asset!.thumbnail_url).toBeTruthy()
    expect(asset!.download_again).toBeUndefined()
  })

  test('a size the server does not state shows while downloading', async () => {
    const { ctx } = setup({ stated: false })
    const done = await capture(ctx, '1', 1)
    expect(done.state).toBe('complete')
    expect(ctx.db.select().from(blobs).all()).toHaveLength(0)
    expect(ctx.db.select().from(removedMedia).get()).toMatchObject({
      reason: 'size',
      size: null,
    })
    const [asset] = getCollection(ctx, done.collectionId).assets
    expect(asset).toMatchObject({ oversize: true })
    expect(asset!.source_size).toBeUndefined()
  })

  test('a file within the limit, or with no limit, is downloaded', async () => {
    const within = setup()
    expect((await capture(within.ctx, '1', 2)).state).toBe('complete')
    expect(within.ctx.db.select().from(blobs).get()).toMatchObject({
      size: BIG.length,
    })
    await within.ctx.queue.stop()
    const unlimited = setup()
    expect((await capture(unlimited.ctx, '1', 0)).state).toBe('complete')
    expect(unlimited.ctx.db.select().from(removedMedia).all()).toEqual([])
    expect(unlimited.ctx.db.select().from(blobs).all()).toHaveLength(1)
  })

  test('without a limit set, a file of any size is downloaded', async () => {
    const { ctx } = setup()
    expect((await capture(ctx, '1')).state).toBe('complete')
    expect(ctx.db.select().from(blobs).all()).toHaveLength(1)
  })

  test('a later capture under the same limit asks for nothing; a larger limit downloads it', async () => {
    const { ctx, requests } = setup()
    await capture(ctx, '1', 1)
    requests.length = 0
    const again = await capture(ctx, '1', 1)
    expect(again.state).toBe('complete')
    expect(requests).toEqual([])
    expect(
      ctx.db.select().from(assets).where(eq(assets.captureId, again.id)).get(),
    ).toMatchObject({ state: 'removed' })

    const larger = await capture(ctx, '1', 4)
    expect(larger.state).toBe('complete')
    expect(requests).toEqual([VIDEO])
    // The mark is gone, its thumbnail is the blob's, and the collection's
    // earlier assets of the media have the file too.
    expect(ctx.db.select().from(removedMedia).all()).toEqual([])
    const blob = ctx.db.select().from(blobs).get()!
    expect(blob.size).toBe(BIG.length)
    expect(ctx.db.select().from(blobThumbnails).get()).toMatchObject({
      blobId: blob.id,
      state: 'ready',
      width: 320,
    })
    expect(
      ctx.db
        .select()
        .from(assets)
        .all()
        .map((a) => a.state),
    ).toEqual(['ready', 'ready', 'ready'])
  })

  test('restoring downloads it by hand, whatever the limit', async () => {
    const { ctx, requests } = setup()
    const done = await capture(ctx, '1', 1)
    const asset = ctx.db.select().from(assets).get()!
    requests.length = 0
    expect(await restoreMedia(ctx, done.collectionId, asset.id)).toMatchObject({
      state: 'downloading',
    })
    await ctx.queue.drain()
    expect(requests).toEqual([VIDEO])
    expect(ctx.db.select().from(removedMedia).all()).toEqual([])
    expect(ctx.db.select().from(assets).get()).toMatchObject({
      state: 'ready',
    })
    const [view] = getCollection(ctx, done.collectionId).assets
    expect(view).toMatchObject({ state: 'ready', size: BIG.length })
    expect(view!.oversize).toBeUndefined()
  })
})
