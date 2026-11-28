import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { captureHandlers } from '#capture/handlers.ts'
import { submit } from '#capture/submit.ts'
import {
  assets,
  collections,
  sourceResponseBodies,
  sourceResponses,
} from '#db/schema.ts'
import { getCollection } from '#library/read.ts'
import { PLATFORM_MEDIA } from '#library/views.ts'
import { readSetting } from '#settings.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform } from '#testing/fake-platform.ts'
import { FakeS3 } from '#testing/fake-s3.ts'
import { entity, graph } from '#testing/library.ts'
import { recordingLogger, type LogEntry } from '#testing/logs.ts'
import { BACKFILL_KEY, backfillVideoVariants } from './variants-backfill.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Resource, VideoVariant } from '#platforms/protocol.ts'
import type { RawStore } from '#raw/store.ts'

const variant = (height: number): VideoVariant => ({
  url: `https://v.test/${height}.mp4`,
  bitrate: height * 1000,
  width: Math.round((height * 16) / 9),
  height,
})
const clip = (key: string, variants?: VideoVariant[]): Resource => ({
  url: `https://v.test/${key}.mp4`,
  kind: 'video',
  immutableKey: `fake:media:video:${key}`,
  altText: '',
  sensitive: false,
  purpose: '',
  thumbnailUrl: `https://i.test/${key}-poster.jpg`,
  ...(variants ? { variants } : {}),
})
const photo: Resource = {
  url: 'https://i.test/photo.jpg',
  kind: 'image',
  immutableKey: 'fake:media:image:photo',
  altText: '',
  sensitive: false,
  purpose: '',
}

let ctx: CaptureContext | undefined
beforeAll(() => {
  PLATFORM_MEDIA.fake = { image: ['i.test'], video: ['v.test'] }
})
afterAll(() => {
  delete PLATFORM_MEDIA.fake
})
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/**
 * Posts by id with their media as a capture lists it. A post in `raw`
 * keeps that raw response, which lists videos by key with their
 * renditions (`{ "videos": [{ "key": "a", "formats": [...] }] }`), read
 * by the platform's `rawVariants`. Every file downloaded is counted.
 */
function setup(
  posts: Record<string, Resource[]>,
  options: { raw?: Record<string, object>; store?: RawStore } = {},
) {
  const downloaded: string[] = []
  const { logger, entries } = recordingLogger()
  const platform = fakePlatform({
    current: (req) => {
      const media = posts[req.externalId]!
      const raw = options.raw?.[req.externalId]
      return {
        text: `post ${req.externalId}`,
        resources: media,
        sourceResponses: raw
          ? [
              {
                body: Buffer.from(JSON.stringify(raw)),
                contentType: 'application/json',
                sourceUrl: `https://api.test/${req.externalId}`,
                visibility: 1,
              },
            ]
          : [],
        graph: graph([
          entity(
            'root',
            'fake.post',
            req.externalId,
            {},
            media.map((_, i) => i),
          ),
        ]),
      }
    },
  })
  const c = testContext({
    platforms: [
      {
        ...platform,
        rawVariants: (body) =>
          (
            JSON.parse(Buffer.from(body).toString()) as {
              videos?: { key: string; formats: VideoVariant[] }[]
            }
          ).videos?.map((video) => ({
            immutableKey: `fake:media:video:${video.key}`,
            variants: video.formats,
          })) ?? [],
      },
    ],
    handlers: captureHandlers,
    logger,
    ...(options.store ? { raw: options.store } : {}),
    fetch: async (input) => {
      const name = new URL(String(input)).pathname.slice(1)
      downloaded.push(String(input))
      return new Response(
        name.endsWith('.mp4')
          ? Buffer.concat([
              Buffer.from([0, 0, 0, 0x18]),
              Buffer.from('ftypmp42'),
              Buffer.from(name.padEnd(64, '.')),
            ])
          : Buffer.concat([
              Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
              Buffer.from(name),
            ]),
      )
    },
  })
  ctx = c
  c.queue.start()
  return { c, downloaded, entries }
}

async function capture(c: CaptureContext, id: string) {
  submit(c, { url: `https://fake.test/p/${id}` })
  await c.queue.drain()
}

/** The post's collection as the web reads it. */
function read(c: CaptureContext, id: string) {
  const row = c.db
    .select({ id: collections.id })
    .from(collections)
    .where(eq(collections.externalId, id))
    .get()!
  return getCollection(c, row.id)
}

/** Each media item of a post: its renditions as the web gets them. */
const variantsOf = (c: CaptureContext, id: string) =>
  read(c, id).assets.map((asset) => asset.platform?.variants)

/** As videos captured before `assets.variants` were. */
function forget(c: CaptureContext) {
  c.db.update(assets).set({ variants: null }).run()
}

const progress = (c: CaptureContext) =>
  JSON.parse(readSetting(c.db, BACKFILL_KEY) ?? 'null')

const backfillLogs = (entries: LogEntry[]) =>
  entries.filter((entry) => entry.msg === 'video variants backfill')

describe('at capture', () => {
  test('the renditions’ links are kept; only the media itself is downloaded', async () => {
    const { c, downloaded } = setup({
      '1': [photo, clip('a', [variant(1080), variant(720)])],
    })
    await capture(c, '1')
    const [image, video] = read(c, '1').assets
    expect(image!.platform).toEqual({ url: photo.url })
    expect(video!.platform).toEqual({
      url: 'https://v.test/a.mp4',
      poster: 'https://i.test/a-poster.jpg',
      variants: [variant(1080), variant(720)],
    })
    expect(downloaded.filter((url) => url.includes('v.test'))).toEqual([
      'https://v.test/a.mp4',
    ])
  })

  test('platforms not listed and other hosts get no platform addresses; removed media does', async () => {
    const { c } = setup({
      '1': [
        { ...photo, url: 'https://elsewhere.test/p.jpg' },
        clip('a', [variant(720), { url: 'https://elsewhere.test/v.mp4' }]),
      ],
    })
    await capture(c, '1')
    const [image, video] = read(c, '1').assets
    expect(image!.platform).toBeUndefined()
    expect(video!.platform?.variants).toEqual([variant(720)])
    delete PLATFORM_MEDIA.fake
    try {
      expect(read(c, '1').assets[1]!.platform).toBeUndefined()
    } finally {
      PLATFORM_MEDIA.fake = { image: ['i.test'], video: ['v.test'] }
    }
    c.db
      .update(assets)
      .set({ state: 'removed' })
      .where(eq(assets.id, video!.id))
      .run()
    // Its file is gone: the platform's is what there is to show.
    expect(read(c, '1').assets[1]!.platform?.url).toBe('https://v.test/a.mp4')
  })
})

describe('backfillVideoVariants', () => {
  test('videos saved before get the renditions their raw responses list, or none', async () => {
    const { c, entries } = setup(
      {
        // Post 2 kept no raw response of its own; post 1's lists its video.
        '1': [clip('a'), clip('b'), photo],
        '2': [clip('a')],
        // Its raw response does not list its video; post 4 kept none.
        '3': [clip('c')],
        '4': [clip('d')],
      },
      {
        raw: {
          '1': {
            videos: [
              { key: 'a', formats: [variant(1080), variant(720)] },
              { key: 'b', formats: [variant(480)] },
            ],
          },
          '3': { videos: [{ key: 'other', formats: [variant(360)] }] },
        },
      },
    )
    for (const id of ['1', '2', '3', '4']) await capture(c, id)
    forget(c)
    expect(variantsOf(c, '1')).toEqual([undefined, undefined, undefined])
    expect(await backfillVideoVariants(c)).toBe(1)
    expect(variantsOf(c, '1')).toEqual([
      [variant(1080), variant(720)],
      [variant(480)],
      undefined,
    ])
    expect(variantsOf(c, '2')).toEqual([[variant(1080), variant(720)]])
    expect(variantsOf(c, '3')).toEqual([[]])
    expect(variantsOf(c, '4')).toEqual([[]])
    expect(progress(c)).toMatchObject({ done: true })
    // Post 1's body served b and post 2's a as well: three lookups.
    expect(backfillLogs(entries)).toEqual([
      expect.objectContaining({
        assets: 6,
        videos: 3,
        found: 1,
        none: 2,
        unreadable: 0,
        done: true,
      }),
    ])
    // Done: the next passes do nothing.
    expect(await backfillVideoVariants(c)).toBe(0)
  })

  test('it resumes where a pass stopped and stops once done', async () => {
    const { c, entries } = setup(
      { '1': [clip('a')], '2': [clip('b')], '3': [clip('c')] },
      {
        raw: {
          '1': { videos: [{ key: 'a', formats: [variant(720)] }] },
          '2': { videos: [{ key: 'b', formats: [variant(480)] }] },
          '3': { videos: [{ key: 'c', formats: [variant(360)] }] },
        },
      },
    )
    for (const id of ['1', '2', '3']) await capture(c, id)
    forget(c)
    // Busy after the first batch of one asset.
    let idle = 1
    expect(await backfillVideoVariants(c, () => idle-- > 0, 1)).toBe(1)
    expect(variantsOf(c, '1')).toEqual([[variant(720)]])
    expect(variantsOf(c, '2')).toEqual([undefined])
    const first = progress(c)
    expect(first.done).toBeUndefined()
    expect(first.after).toBe(read(c, '1').assets[0]!.id)
    // The next pass goes on from there, to the end.
    expect(await backfillVideoVariants(c, () => true, 1)).toBe(3)
    expect(variantsOf(c, '2')).toEqual([[variant(480)]])
    expect(variantsOf(c, '3')).toEqual([[variant(360)]])
    expect(progress(c).done).toBe(true)
    expect(backfillLogs(entries).map((entry) => entry.done)).toEqual([
      false,
      true,
    ])
    // A video captured afterwards keeps its own (or none): nothing to do.
    expect(await backfillVideoVariants(c)).toBe(0)
  })

  test('a body in the raw bucket is read there; one it cannot read is left for later', async () => {
    const s3 = await new FakeS3({ bucket: 'raw-private' }).start()
    try {
      const store = s3.rawStore()
      const { c, entries } = setup(
        { '1': [clip('a')], '2': [clip('b')] },
        {
          raw: {
            '1': { videos: [{ key: 'a', formats: [variant(720)] }] },
            '2': { videos: [{ key: 'b', formats: [variant(480)] }] },
          },
          store,
        },
      )
      await capture(c, '1')
      await capture(c, '2')
      forget(c)
      // As the raw upload leaves them: the bodies only in the bucket (moved
      // already, unless the upload has not run yet).
      const rows = c.db.select().from(sourceResponses).all()
      for (const row of rows) {
        const local = c.db
          .select()
          .from(sourceResponseBodies)
          .where(eq(sourceResponseBodies.responseId, row.id))
          .get()
        if (local) await store.store(row.sha256, local.body)
      }
      c.db.delete(sourceResponseBodies).run()
      // Post 2's object is gone from the bucket.
      const [, gone] = rows.toSorted((a, b) =>
        a.sourceUrl.localeCompare(b.sourceUrl),
      )
      await store.delete(gone!.sha256)
      expect(await backfillVideoVariants(c)).toBe(1)
      expect(variantsOf(c, '1')).toEqual([[variant(720)]])
      expect(variantsOf(c, '2')).toEqual([undefined])
      expect(backfillLogs(entries)).toEqual([
        expect.objectContaining({ found: 1, unreadable: 1, done: true }),
      ])
    } finally {
      await s3.stop()
    }
  })

  test('every query it runs finds rows by an index, scanning no table', async () => {
    const { c } = setup(
      { '1': [clip('a'), photo], '2': [clip('a')] },
      { raw: { '1': { videos: [{ key: 'a', formats: [variant(720)] }] } } },
    )
    await capture(c, '1')
    await capture(c, '2')
    forget(c)
    // What the backfill prepares, as it is run.
    const client = c.db.$client
    const prepare = client.prepare.bind(client)
    const ran: string[] = []
    client.prepare = (text: string) => {
      if (/^\s*(?:select|update)\b/i.test(text)) ran.push(text)
      return prepare(text)
    }
    try {
      await backfillVideoVariants(c)
    } finally {
      client.prepare = prepare
    }
    expect(variantsOf(c, '2')).toEqual([[variant(720)]])
    // The walk, the platform, the raw responses of the media, the body and
    // the update are all among them.
    const all = ran.join('\n')
    expect(all).toMatch(/FROM assets a WHERE a\.id > \?/)
    expect(all).toMatch(/JOIN collections co ON co\.id = ca\.collection_id/)
    expect(all).toMatch(/FROM source_responses r/)
    expect(all).toMatch(/source_response_bodies/)
    expect(all).toMatch(/UPDATE assets SET variants/)
    for (const text of ran) {
      const plan = prepare(`EXPLAIN QUERY PLAN ${text}`)
        .all(
          ...Array.from<null>({ length: text.split('?').length - 1 }).fill(
            null,
          ),
        )
        .map((row) => String(row.detail))
      expect(
        plan.filter((step) => step.startsWith('SCAN ')),
        `${text}\n${plan.join('\n')}`,
      ).toEqual([])
    }
  })
})
