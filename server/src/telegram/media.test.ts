import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { InputFile, type Api } from 'grammy'
import { afterEach, describe, expect, test } from 'vitest'
import { mediaKey } from '#capture/media-key.ts'
import { assets, blobs, telegramMedia } from '#db/schema.ts'
import { postGraph } from '#testing/fake-platform.ts'
import { capture, image, libraryContext } from '#testing/library.ts'
import { MAX_UPLOAD, Media, type Sendable } from './media.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const BOT = '42'
const CHAT = { chatId: '1001' }
const BYTES = Buffer.from('a made-up photo')
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const byHash = (a: { hash: string }, b: { hash: string }) =>
  a.hash.localeCompare(b.hash)

/**
 * A media sender whose Bot API reads each upload whole, as Telegram does,
 * and answers with a new file id; the platform's media server is `serve`.
 */
function setup(serve?: (url: string) => Response) {
  const { ctx: created, handle } = libraryContext(() => ({}))
  ctx = created
  const fetched: string[] = []
  const uploads: Buffer[] = []
  let next = 1
  const answer = async (media: unknown) => {
    if (media instanceof InputFile) {
      const raw = await media.toRaw()
      const chunks: Uint8Array[] = []
      if (raw instanceof Uint8Array) chunks.push(raw)
      else for await (const chunk of raw) chunks.push(chunk)
      uploads.push(Buffer.concat(chunks))
    }
    return {
      message_id: next,
      photo: [{ file_id: `photo-${next++}`, width: 1, height: 1 }],
    }
  }
  const api = {
    sendPhoto: (_chat: string, media: unknown) => answer(media),
  } as unknown as Api
  const media = new Media({
    api,
    db: created.db,
    blobs: created.blobs,
    botId: BOT,
    fetch: async (input) => {
      fetched.push(String(input))
      return serve?.(String(input)) ?? new Response(BYTES)
    },
  })
  return { ctx: created, handle, media, fetched, uploads }
}

const remote = (url: string, reuseKey: string): Sendable => ({
  kind: 'image',
  mime: 'image/jpeg',
  sensitive: false,
  size: 0,
  remote: { url, reuseKey },
})

const kept = (c: AccountsContext) =>
  c.db
    .select({ hash: telegramMedia.hash, fileId: telegramMedia.fileId })
    .from(telegramMedia)
    .where(eq(telegramMedia.botId, BOT))
    .all()
    .toSorted(byHash)

describe('media from a platform, not stored here', () => {
  test('is streamed from its server to Telegram, its file id kept under its reuse key and the hash of its bytes', async () => {
    const { ctx, media, fetched, uploads } = setup()
    await media.sendItem(CHAT, remote('https://cdn.test/1.jpg', 'key-1'))
    expect(fetched).toEqual(['https://cdn.test/1.jpg'])
    expect(uploads).toEqual([BYTES])
    expect(kept(ctx)).toEqual(
      [
        { hash: 'm:key-1', fileId: 'photo-1' },
        { hash: sha(BYTES), fileId: 'photo-1' },
      ].toSorted(byHash),
    )
    // Sent again by its file id, its server not asked.
    await media.sendItem(CHAT, remote('https://cdn.test/1-again.jpg', 'key-1'))
    // A capture that stored the same bytes takes the same file id.
    await media.sendItem(CHAT, {
      kind: 'image',
      mime: 'image/jpeg',
      sensitive: false,
      size: BYTES.length,
      sha256: sha(BYTES),
    })
    expect(fetched).toHaveLength(1)
    expect(uploads).toHaveLength(1)
  })

  test('takes the file id of a capture that stored the same rendition, without asking its server', async () => {
    const { ctx, handle, media, fetched, uploads } = setup()
    const resource = image('photo.jpg', { immutableKey: 'image:1' })
    handle.current = (req) => ({
      text: 'A post',
      graph: postGraph(req.externalId, { text: 'A post' }, undefined, {
        resourceIndices: [0],
      }),
      resources: [resource],
    })
    await capture(ctx, 'https://fake.test/p/1')
    const [stored] = ctx.db
      .select({ hash: blobs.hash })
      .from(assets)
      .innerJoin(blobs, eq(blobs.id, assets.blobId))
      .all()
    // The capture's result went to Telegram before.
    ctx.db
      .insert(telegramMedia)
      .values({
        botId: BOT,
        hash: stored!.hash,
        representation: 'photo',
        fileId: 'from-capture',
      })
      .run()
    const key = mediaKey('fake', resource)
    const sent = await media.sendItem(
      CHAT,
      remote('https://cdn.test/photo.jpg', key),
    )
    expect(sent.message_id).toBe(1)
    expect(fetched).toEqual([])
    expect(uploads).toEqual([])
  })

  test('without an immutable key, it is streamed each time and no file id is kept', async () => {
    const { ctx, media, fetched } = setup()
    await media.sendItem(CHAT, remote('https://cdn.test/2.jpg', ''))
    await media.sendItem(CHAT, remote('https://cdn.test/2.jpg', ''))
    expect(fetched).toHaveLength(2)
    expect(kept(ctx)).toEqual([])
  })

  test('one larger than Telegram takes is not uploaded, whether its server says so or not', async () => {
    const { ctx, media, uploads } = setup((url) =>
      url.endsWith('/stated.jpg')
        ? new Response(BYTES, {
            headers: { 'content-length': String(MAX_UPLOAD + 1) },
          })
        : new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(1 << 20))
              },
            }),
          ),
    )
    for (const name of ['stated', 'unstated'])
      await expect(
        media.sendItem(CHAT, remote(`https://cdn.test/${name}.jpg`, name)),
      ).rejects.toThrow()
    expect(uploads).toEqual([])
    expect(kept(ctx)).toEqual([])
  })

  test('one whose download breaks off is not kept', async () => {
    const { ctx, media } = setup(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]))
              controller.error(new Error('connection reset'))
            },
          }),
        ),
    )
    await expect(
      media.sendItem(CHAT, remote('https://cdn.test/3.jpg', 'key-3')),
    ).rejects.toThrow('媒体下载被中断')
    expect(kept(ctx)).toEqual([])
  })
})
