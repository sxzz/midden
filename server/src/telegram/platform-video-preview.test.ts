// A platform's own videos in a link previewed (Bilibili's): the cover
// first, then the video edited in where Telegram takes it.
import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { captureHandlers } from '#capture/handlers.ts'
import {
  telegramDeliveries,
  telegramMedia,
  telegramPreviewChats,
} from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import {
  fakePlatform,
  postGraph,
  type FakeFetch,
} from '#testing/fake-platform.ts'
import {
  defaultReply,
  FakeTelegram,
  readMessage,
} from '#testing/fake-telegram.ts'
import { launchBot, type BotHandle } from './launch.ts'
import { VIDEO_PENDING } from './parts.ts'
import { RICH_TEXT } from './send.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { OpenedMedia } from '#platforms/platform.ts'

const OWNER = 7
const VIEWER = 8
const GROUP = -100
const POST = 'https://fake.test/p/1'
const VIDEO = 'https://fake.test/own/1.mp4'
const COVER = 'https://m.test/1/cover.jpg'
const BIG = 60_000_000

let telegram: FakeTelegram
let bot: BotHandle | undefined
let ctx: AccountsContext | undefined
let pending: unknown[] = []
let nextId = 1

beforeEach(async () => {
  telegram = await new FakeTelegram().start()
  pending = []
  text = 'hello'
})
afterEach(async () => {
  await bot?.stop()
  bot = undefined
  await ctx?.queue.stop()
  ctx = undefined
  await telegram.stop()
})

let text = 'hello'

/** A post with one video of the platform's own, its cover at `m.test`. */
const answer: FakeFetch = (req) => ({
  text,
  authorName: 'Author',
  resources: [
    {
      url: VIDEO,
      kind: 'video',
      immutableKey: 'video:1',
      altText: '',
      sensitive: false,
      purpose: '',
      width: 1280,
      height: 720,
      thumbnailUrl: COVER,
    },
  ],
  graph: postGraph(req.externalId, {}, undefined, { resourceIndices: [0] }),
})

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

/**
 * The bot over a platform whose videos it opens itself, `open` saying how
 * large one is and what its bytes are.
 */
async function start(video: {
  size: number
  body: () => AsyncIterable<Uint8Array>
}) {
  const opened: string[] = []
  const read: string[] = []
  const http: string[] = []
  const base = fakePlatform({ current: answer })
  ctx = testContext({
    logger: pino({ level: 'silent' }),
    platforms: [
      {
        ...base,
        media: {
          public: true,
          handles: (url) => url.startsWith('https://fake.test/own/'),
          open: (req): Promise<OpenedMedia> => {
            opened.push(req.url)
            return Promise.resolve({
              size: video.size,
              mime: 'video/mp4',
              body: (async function* () {
                read.push(req.url)
                yield* video.body()
              })(),
            })
          },
        },
      },
    ],
    handlers: captureHandlers,
    fetch: (input) => {
      http.push(String(input))
      return Promise.resolve(new Response(JPEG))
    },
  })
  ctx.queue.start()
  // An edit that uploads a video answers with its file id.
  telegram.reply = (call) => {
    if (call.method === 'getUpdates') return { result: pending.splice(0) }
    const rich = call.body.rich_message
    if (
      call.method === 'editMessageText' &&
      typeof rich === 'string' &&
      rich.includes('"video"')
    )
      return {
        result: {
          message_id: 1,
          date: 0,
          chat: { id: OWNER, type: 'private' },
          rich_message: {
            blocks: [{ type: 'video', video: { file_id: 'video-file' } }],
          },
        },
      }
    return defaultReply(call)
  }
  bot = launchBot({
    ctx,
    token: '1:test',
    owner: String(OWNER),
    webAppUrl: 'https://midden.test/',
    version: 'test',
    client: { apiRoot: telegram.apiRoot },
    requestTimeoutMs: 1000,
    stopTimeoutMs: 200,
  })
  await bot.settled
  return { ctx, opened, read, http }
}

/** `/p <link>` in private, or a link in a group's message. */
function ask(text: string, chat: object = privateChat, from = OWNER) {
  const id = nextId++
  const at = text.indexOf('https://')
  pending.push({
    update_id: id,
    message: {
      message_id: id,
      date: 0,
      chat,
      from: { id: from, is_bot: false, first_name: 'P' },
      text,
      entities: [
        ...(text.startsWith('/')
          ? [{ type: 'bot_command', offset: 0, length: 2 }]
          : []),
        { type: 'url', offset: at, length: text.length - at },
      ],
    },
  })
}
const privateChat = { id: OWNER, type: 'private', first_name: 'P' }

/** Each rich message sent or edited: its blocks' types and its text. */
const edits = (chat = OWNER) =>
  telegram.calls
    .filter(
      (call) =>
        (call.method === 'sendRichMessage' ||
          call.method === 'editMessageText') &&
        call.body.rich_message &&
        String(call.body.chat_id) === String(chat),
    )
    .map((call) => ({
      // JSON text in an upload, else as it is.
      blocks: (
        (typeof call.body.rich_message === 'string'
          ? JSON.parse(call.body.rich_message)
          : call.body.rich_message) as { blocks: { type: string }[] }
      ).blocks.map((b) => b.type),
      text: readMessage(call.body).text,
    }))

const eventually = <T>(fn: () => T) => expect.poll(fn, { timeout: 8000 })
const done = (c: AccountsContext) =>
  eventually(() => c.db.select().from(telegramDeliveries).all().at(-1)?.state)

async function* bytes() {
  await Promise.resolve()
  yield Buffer.from('fixture mp4')
}

describe('a video only its platform hands out', { timeout: 20_000 }, () => {
  test('comes as its cover first, then edited in; once known, at once', async () => {
    const { ctx, opened, read, http } = await start({ size: 11, body: bytes })
    ask(`/p ${POST}`)
    await done(ctx).toBe('done')
    // Said under the cover while the video is on its way, gone with it.
    expect(edits()).toEqual([
      {
        blocks: ['photo', 'paragraph'],
        text: 'Author：\nhello\n\n正在获取视频…',
      },
      { blocks: ['video', 'paragraph'], text: 'Author：\nhello' },
    ])
    // The cover over HTTP, the video from the platform, read once.
    expect(http).toEqual([COVER])
    expect(read).toEqual([VIDEO])
    expect(opened.length).toBeGreaterThanOrEqual(2)
    expect(
      ctx.db
        .select({ fileId: telegramMedia.fileId })
        .from(telegramMedia)
        .where(eq(telegramMedia.representation, 'video'))
        .all(),
    ).toContainEqual({ fileId: 'video-file' })

    // Asked again: Telegram has it, so no cover first.
    const before = edits().length
    ask(`/p ${POST}`)
    await eventually(() => edits().length).toBe(before + 1)
    expect(edits().at(-1)!.blocks).toEqual(['video', 'paragraph'])
    expect(read).toEqual([VIDEO])
  })

  test('too large for Telegram, its cover stays with a note', async () => {
    const { ctx, read } = await start({ size: BIG, body: bytes })
    ask(`/p ${POST}`)
    await done(ctx).toBe('done')
    expect(edits()).toEqual([
      {
        blocks: ['photo', 'paragraph'],
        text: 'Author：\nhello\n\n文件超过 Telegram 大小限制，请在原帖查看。',
      },
    ])
    expect(read).toEqual([])
  })

  test('one that fails to upload leaves its cover, saying so', async () => {
    const { ctx } = await start({
      size: 11,
      // eslint-disable-next-line require-yield
      async *body() {
        await Promise.resolve()
        throw new Error('the server went away')
      },
    })
    ask(`/p ${POST}`)
    await done(ctx).toBe('done')
    expect(edits().at(0)!.text).toBe('Author：\nhello\n\n正在获取视频…')
    expect(edits().at(-1)).toEqual({
      blocks: ['photo', 'paragraph'],
      text: 'Author：\nhello\n\n视频未能发送，请在原帖查看。',
    })
  })

  test('in a group too: said under the cover in public, then gone', async () => {
    const { ctx } = await start({ size: 11, body: bytes })
    ctx.db
      .insert(telegramPreviewChats)
      .values({ chatId: String(GROUP), title: 'G', addedAt: new Date() })
      .run()
    ask(`看看 ${POST}`, { id: GROUP, type: 'supergroup', title: 'G' }, VIEWER)
    await done(ctx).toBe('done')
    expect(edits(GROUP)).toEqual([
      {
        blocks: ['photo', 'paragraph'],
        text: 'Author：\nhello\n\n正在获取视频…',
      },
      { blocks: ['video', 'paragraph'], text: 'Author：\nhello' },
    ])
  })

  test('in parts, the video follows them and nothing says it is coming', async () => {
    text = '长'.repeat(RICH_TEXT + 1)
    const { ctx } = await start({ size: 11, body: bytes })
    ask(`/p ${POST}`)
    await done(ctx).toBe('done')
    const sent = telegram.calls.filter(
      (call) => call.body.chat_id !== undefined,
    )
    expect(sent.some((call) => call.method === 'sendVideo')).toBe(true)
    expect(JSON.stringify(sent.map((call) => call.body))).not.toContain(
      VIDEO_PENDING,
    )
  })
})
