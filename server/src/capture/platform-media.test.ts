import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { addAccount, type AccountsContext } from '#accounts/accounts.ts'
import { assets, blobs, blobThumbnails, captures } from '#db/schema.ts'
import { getCollection } from '#library/read.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import { FakeFailure, fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { jpegOf } from '#testing/images.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { submit } from './submit.ts'
import type { MediaRequest, Platform } from '#platforms/platform.ts'
import type { Resource } from '#platforms/protocol.ts'

// Media a platform hands out itself (`Platform.media`), where a file has
// no address to download: fetched by the same job, through an account.

const PDF = Buffer.from('%PDF-1.7\nfixture')
const COVER = jpegOf(320, 200, 'cover')

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

async function setup(
  files: Record<string, Buffer | (() => never)>,
  resources: Partial<Resource>[],
  options: { public?: boolean } = {},
) {
  const opened: MediaRequest[] = []
  const http: string[] = []
  const base = fakePlatform({
    current: (req) => ({
      text: 'post',
      resources: resources.map((r) => ({
        kind: 'file',
        immutableKey: '',
        altText: '',
        sensitive: false,
        purpose: '',
        url: '',
        ...r,
      })),
      graph: postGraph(req.externalId, { text: 'x' }, undefined, {
        resourceIndices: resources.map((_, i) => i),
      }),
    }),
  })
  const platform: Platform = {
    ...base,
    description: {
      ...base.description,
      // Keeps documents that are neither image nor video.
      providers: base.description.providers.map((p) => ({
        ...p,
        capabilities: [
          ...p.capabilities,
          { name: 'media.file', major: 1, minor: 0 },
        ],
      })),
    },
    media: {
      ...(options.public ? { public: true } : {}),
      handles: (url) => url.startsWith('https://fake.test/own/'),
      open: (req) => {
        opened.push(req)
        const file = files[req.url]
        if (typeof file === 'function') file()
        if (!file)
          throw new FakeFailure(status.NOT_FOUND, '平台上已没有这个文件')
        return Promise.resolve({
          size: (file as Buffer).length,
          mime: req.url.endsWith('.pdf') ? 'application/pdf' : 'text/html',
          body: (async function* () {
            await Promise.resolve()
            yield file as Buffer
          })(),
        })
      },
    },
  }
  ctx = testContext({
    platforms: [platform],
    handlers: captureHandlers,
    fetch: (input) => {
      http.push(String(input))
      return Promise.resolve(new Response(null, { status: 404 }))
    },
  })
  const account = options.public
    ? undefined
    : await addAccount(ctx, 'fake', { credential: Buffer.from('alice') })
  ctx.queue.start()
  return { ctx, opened, http, account: account?.id }
}

describe('media a platform hands out itself', () => {
  test('is read through the capture account, as a file under its own name', async () => {
    const { ctx, opened, http, account } = await setup(
      {
        'https://fake.test/own/atlas.pdf': PDF,
        'https://fake.test/own/atlas.jpg': COVER,
      },
      [
        {
          url: 'https://fake.test/own/atlas.pdf',
          thumbnailUrl: 'https://fake.test/own/atlas.jpg',
          immutableKey: 'atlas',
          fileName: 'atlas "2026"/tides.pdf',
        },
      ],
    )
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
      connectionId: account,
    })
    await ctx.queue.drain()
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'complete' })
    // Nothing went over HTTP, and each request named the account.
    expect(http).toEqual([])
    expect(opened.map((o) => [o.url, o.connectionId])).toEqual([
      ['https://fake.test/own/atlas.pdf', account],
      ['https://fake.test/own/atlas.jpg', account],
    ])
    expect(opened[0]!.credential?.data.toString()).toBe('alice')
    expect(ctx.db.select().from(blobs).get()).toMatchObject({
      mime: 'application/pdf',
      size: PDF.length,
    })
    expect(ctx.db.select().from(blobThumbnails).get()).toMatchObject({
      state: 'ready',
      width: 320,
      height: 200,
    })
    const [asset] = getCollection(ctx, job.collectionId).assets
    expect(asset).toMatchObject({
      kind: 'file',
      state: 'ready',
      mime: 'application/pdf',
      // A name is no path and needs no quoting.
      file_name: 'atlas _2026__tides.pdf',
      thumbnail: true,
    })
  })

  test('media anyone may read is opened without an account', async () => {
    const { ctx, opened } = await setup(
      { 'https://fake.test/own/clip.pdf': PDF },
      [{ url: 'https://fake.test/own/clip.pdf', immutableKey: 'clip' }],
      { public: true },
    )
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    await ctx.queue.drain()
    expect(opened).toEqual([{ url: 'https://fake.test/own/clip.pdf' }])
    expect(getCollection(ctx, job.collectionId).assets[0]).toMatchObject({
      state: 'ready',
      mime: 'application/pdf',
    })
  })

  test('a type a browser would run is kept as bytes to download', async () => {
    const { ctx, account } = await setup(
      { 'https://fake.test/own/page.html': Buffer.from('<script>1</script>') },
      [{ url: 'https://fake.test/own/page.html' }],
    )
    submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
      connectionId: account,
    })
    await ctx.queue.drain()
    expect(ctx.db.select().from(blobs).get()).toMatchObject({
      mime: 'application/octet-stream',
    })
  })

  test('a file the platform no longer has fails for good; one it cannot give now is tried again', async () => {
    const gone = await setup({}, [{ url: 'https://fake.test/own/gone.pdf' }])
    submit(gone.ctx, {
      userId: adminId(gone.ctx.db),
      url: 'https://fake.test/p/1',
      connectionId: gone.account,
    })
    await gone.ctx.queue.drain()
    expect(gone.opened).toHaveLength(1)
    expect(gone.ctx.db.select().from(assets).get()).toMatchObject({
      state: 'failed',
      error: '平台上已没有这个文件',
    })
    await gone.ctx.queue.stop()

    let calls = 0
    const busy = await setup(
      {
        'https://fake.test/own/busy.pdf': () => {
          calls++
          throw new FakeFailure(status.UNAVAILABLE, '平台暂时不可用')
        },
      },
      [{ url: 'https://fake.test/own/busy.pdf' }],
    )
    submit(busy.ctx, {
      userId: adminId(busy.ctx.db),
      url: 'https://fake.test/p/1',
      connectionId: busy.account,
    })
    await busy.ctx.queue.drain()
    // Still to do: the job waits for its next attempt.
    expect(calls).toBe(1)
    expect(busy.ctx.db.select().from(assets).get()).toMatchObject({
      state: 'pending',
    })
  })

  test('a document is not kept where the platform keeps none', async () => {
    ctx = testContext({
      platforms: [
        fakePlatform({
          current: (req) => ({
            text: 'post',
            resources: [
              {
                kind: 'file',
                url: 'https://m.test/a.pdf',
                immutableKey: '',
                altText: '',
                sensitive: false,
                purpose: '',
              },
            ],
            graph: postGraph(req.externalId, { text: 'x' }, undefined, {
              resourceIndices: [0],
            }),
          }),
        }),
      ],
      handlers: captureHandlers,
    })
    ctx.queue.start()
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    await ctx.queue.drain()
    expect(ctx.db.select().from(assets).all()).toEqual([])
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'partial' })
  })
})
