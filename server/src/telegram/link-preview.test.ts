// Links previewed without being saved (/p), against a fake Telegram and a
// made-up platform whose fetches the real queue runs.
import { Buffer } from 'node:buffer'
import { count } from 'drizzle-orm'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { captureHandlers } from '#capture/handlers.ts'
import { mediaKey } from '#capture/media-key.ts'
import { submit } from '#capture/submit.ts'
import {
  assets,
  captures,
  collections,
  library,
  linkPreviews,
  telegramDeliveries,
} from '#db/schema.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import {
  FakeFailure,
  fakePlatform,
  postGraph,
  type FakeFetch,
} from '#testing/fake-platform.ts'
import {
  defaultReply,
  FakeTelegram,
  readMessage,
} from '#testing/fake-telegram.ts'
import { addUser } from '#testing/users.ts'
import { bindAccount } from '#users/telegram.ts'
import { adminId } from '#users/users.ts'
import { launchBot, type BotHandle } from './launch.ts'
import { livePreviewMessage, previewView } from './previews.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { LinkPreview } from '#capture/preview.ts'
import type { Platform } from '#platforms/platform.ts'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

const OWNER = 7
const VIEWER = 8
const WEB = 'https://midden.test/'
const POST = 'https://fake.test/p/1'
const MEDIA = 'https://m.test/1/0.jpg'
const BIG = 60_000_000

let telegram: FakeTelegram
let bot: BotHandle | undefined
let ctx: AccountsContext | undefined
let pending: unknown[] = []
let nextId = 1

beforeEach(async () => {
  telegram = await new FakeTelegram().start()
  pending = []
  telegram.reply = (call) =>
    call.method === 'getUpdates'
      ? { result: pending.splice(0) }
      : defaultReply(call)
})
afterEach(async () => {
  await bot?.stop()
  bot = undefined
  await ctx?.queue.stop()
  ctx = undefined
  await telegram.stop()
})

/** A post with one image, its media at `m.test`. */
const answer: FakeFetch = (req) => ({
  text: 'hello',
  authorName: 'Author',
  resources: [
    {
      url: `https://m.test/${req.externalId}/0.jpg`,
      kind: 'image',
      immutableKey: `image:${req.externalId}`,
      altText: '',
      sensitive: false,
      purpose: '',
    },
  ],
  graph: postGraph(req.externalId, {}, undefined, { resourceIndices: [0] }),
})

/**
 * The bot over the made-up platform; `sizes` are what the media server
 * states of a file (HEAD), which answers its bytes otherwise.
 */
async function start(options: { sizes?: Record<string, number> } = {}) {
  const fetch = { current: answer }
  const asked: string[] = []
  const media: { method: string; url: string }[] = []
  ctx = testContext({
    logger: pino({ level: 'silent' }),
    platforms: [
      fakePlatform({
        current: (req) => {
          asked.push(req.externalId)
          return fetch.current(req)
        },
      }),
    ],
    handlers: captureHandlers,
    fetch: async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      media.push({ method, url })
      const size = options.sizes?.[url]
      if (method === 'HEAD')
        return new Response(null, {
          headers: size ? { 'content-length': String(size) } : {},
        })
      return new Response(
        Buffer.concat([
          Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
          Buffer.from(url),
        ]),
      )
    },
  })
  ctx.queue.start()
  const viewer = addUser(ctx.db, '朋友')
  bindAccount(ctx.db, viewer, { id: String(VIEWER), name: 'V' }, String(OWNER))
  bot = launchBot({
    ctx,
    token: '1:test',
    owner: String(OWNER),
    webAppUrl: WEB,
    version: 'test',
    client: { apiRoot: telegram.apiRoot },
    requestTimeoutMs: 1000,
    stopTimeoutMs: 200,
  })
  await bot.settled
  return { ctx, fetch, asked, media, viewer }
}

const person = (id: number) => ({ id, is_bot: false, first_name: 'P' })
const privateChat = (id: number) => ({ id, type: 'private', first_name: 'P' })

/** A message in a private chat, its links marked as Telegram marks them. */
function send(from: number, text: string) {
  const id = nextId++
  const entities = [...text.matchAll(/https?:\/\/\S+/g)].map((m) => ({
    type: 'url',
    offset: m.index,
    length: m[0].length,
  }))
  if (text.startsWith('/'))
    entities.unshift({ type: 'bot_command', offset: 0, length: 2 })
  pending.push({
    update_id: id,
    message: {
      message_id: id,
      date: 0,
      chat: privateChat(from),
      from: person(from),
      text,
      entities,
    },
  })
}

const MESSAGES = new Set([
  'sendMessage',
  'sendRichMessage',
  'editMessageText',
  'sendPhoto',
])
/** What the bot sent or edited, as people read it. */
const shown = () =>
  telegram.calls
    .filter((call) => MESSAGES.has(call.method))
    .map((call) => ({ method: call.method, ...readMessage(call.body) }))

/** Deliveries are looked at once a second. */
const eventually = <T>(fn: () => T) => expect.poll(fn, { timeout: 5000 })

const rows = (c: AccountsContext, table: SQLiteTable) =>
  c.db.select({ n: count() }).from(table).get()!.n

describe('/p in private', { timeout: 15_000 }, () => {
  test('a link is fetched, shown as a capture result shows it, and nothing is saved', async () => {
    const { ctx, media, fetch } = await start()
    // The platform answers once the progress shows.
    fetch.current = async (req) => {
      await eventually(() => shown().length).toBe(1)
      return answer(req)
    }
    send(OWNER, `/p ${POST}`)
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    const messages = shown()
    // Its progress first, then that message edited into the post, media
    // and all, with the original alone under it: nothing in midden.
    expect(messages[0]).toMatchObject({
      method: 'sendRichMessage',
      text: `正在获取预览…\n${POST}`,
    })
    expect(messages.at(-1)).toMatchObject({
      method: 'editMessageText',
      rich: true,
      buttons: [[{ text: '原帖', url: POST }]],
    })
    const edit = telegram.calls.findLast(
      (call) => call.method === 'editMessageText',
    )!
    const rich = JSON.parse(String(edit.body.rich_message)) as {
      blocks: { type: string }[]
    }
    expect(rich.blocks.map((b) => b.type)).toEqual(['photo', 'paragraph'])
    // The image came from its server as it was sent.
    expect(media.filter((m) => m.method === 'GET')).toEqual([
      { method: 'GET', url: MEDIA },
    ])
    for (const table of [collections, library, captures, assets])
      expect(rows(ctx, table)).toBe(0)
    expect(rows(ctx, linkPreviews)).toBe(1)
    await eventually(() =>
      ctx.db.select().from(telegramDeliveries).get(),
    ).toMatchObject({ kind: 'preview', state: 'done' })
  })

  test('a bound user previews too; asking twice shows it twice, fetched once', async () => {
    const { asked } = await start()
    send(VIEWER, `/p ${POST}`)
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    const first = shown().length
    send(VIEWER, `/p ${POST}`)
    await eventually(() => shown().slice(first).at(-1)?.text).toBe(
      'Author：\nhello',
    )
    expect(asked).toEqual(['1'])
  })

  test('a medium larger than Telegram takes is left out, said to be on the original', async () => {
    const { media } = await start({ sizes: { [MEDIA]: BIG } })
    send(OWNER, `/p ${POST}`)
    await eventually(() => shown().at(-1)?.text).toBe(
      'Author：\nhello\n\n文件超过 Telegram 大小限制，请在原帖查看。',
    )
    expect(media.filter((m) => m.method === 'GET')).toEqual([])
  })

  test('a link that cannot be fetched says why, in place of its progress', async () => {
    const { fetch } = await start()
    fetch.current = async () => {
      await eventually(() => shown().length).toBe(1)
      throw new FakeFailure(status.NOT_FOUND, '动态不存在')
    }
    send(OWNER, `/p ${POST}`)
    await eventually(() => shown().at(-1)).toMatchObject({
      method: 'editMessageText',
      text: `预览失败\n输入：${POST}\n动态不存在`,
    })
  })

  test('a link in the library is shown from its saved version, as a live one is, the platform not asked', async () => {
    const { ctx, asked } = await start()
    submit(ctx, { url: POST, userId: adminId(ctx.db) })
    await ctx.queue.drain()
    asked.length = 0
    send(VIEWER, `/p ${POST}`)
    // Nothing tells it was saved: no way into midden.
    await eventually(() => shown().at(-1)?.buttons).toEqual([
      [{ text: '原帖', url: POST }],
    ])
    expect(shown().at(-1)?.text).toBe('Author：\nhello')
    expect(asked).toEqual([])
    expect(rows(ctx, linkPreviews)).toBe(0)
  })

  test('without a link, it says what to send', async () => {
    await start()
    send(OWNER, '/p')
    await eventually(() => shown().at(-1)?.text).toBe(
      '请在 /p 后附上要预览的链接。',
    )
  })

  test('a link no platform supports is answered as one sent to save is', async () => {
    const { ctx } = await start()
    send(OWNER, '/p https://elsewhere.test/a')
    await eventually(() => shown().at(-1)?.text).toBe(
      '请发送支持的链接，或使用 /help。',
    )
    expect(rows(ctx, linkPreviews)).toBe(0)
  })
})

describe('a preview as a collection', () => {
  const row = (resources: LinkPreview['resources']): LinkPreview => ({
    id: 'p1',
    identity: 'fake|post||1',
    url: POST,
    input: POST,
    adapterId: 'fake',
    providerId: 'public',
    connectionId: null,
    userId: null,
    counted: false,
    state: 'done',
    payload: {
      text: 'hello',
      text_kind: 'plain',
      warnings: [],
      adapter_version: '1',
    },
    resources,
    error: null,
    createdAt: new Date(0),
    fetchedAt: new Date(0),
  })
  const resource = (url: string, extra: object = {}) => ({
    url,
    kind: 'image',
    immutableKey: '',
    altText: '',
    sensitive: false,
    purpose: '',
    ...extra,
  })

  test('its media are on the platform, by their reuse key; what only the platform hands out or cannot be had is not sent', () => {
    const base = fakePlatform({ current: () => ({}) })
    const platform: Platform = {
      ...base,
      media: {
        handles: (url) => url.startsWith('tg:'),
        open: () => Promise.reject(new Error('not here')),
      },
    }
    const c = testContext({ platforms: [platform] })
    const keyed = resource('https://m.test/a.png', { immutableKey: 'image:a' })
    const view = previewView(
      { ctx: c },
      row([
        keyed,
        resource('https://m.test/b.mp4', { kind: 'video' }),
        resource('tg:1/2'),
        resource('https://m.test/c.jpg', {
          unavailable: { reason: 'Deleted' },
        }),
      ]),
    )!
    expect(view.assets).toMatchObject([
      {
        state: 'ready',
        mime: 'image/png',
        remote: {
          url: 'https://m.test/a.png',
          reuseKey: mediaKey('fake', keyed),
        },
      },
      {
        state: 'ready',
        mime: 'video/mp4',
        remote: { url: 'https://m.test/b.mp4', reuseKey: '' },
      },
      { state: 'skipped' },
      { state: 'unavailable' },
    ])
    expect(view.assets[2]).not.toHaveProperty('remote')
    expect(view.assets[3]).not.toHaveProperty('remote')
    c.queue.stop().catch(() => {})
  })

  test('what was not fetched is said so, without the reasons a saved one gives', () => {
    const c = testContext({
      platforms: [fakePlatform({ current: () => ({}) })],
    })
    const fetched = row([])
    const view = previewView(
      { ctx: c },
      {
        ...fetched,
        payload: {
          ...fetched.payload!,
          warnings: ['部分资源类型不支持或资源数量超过限制'],
          incomplete: true,
        },
      },
    )!
    const message = livePreviewMessage({ ctx: c }, view, 'partial')
    expect(message.text).toBe('hello\n\n部分内容未能获取')
    expect(message.keyboard).toEqual([[{ text: '原帖', url: POST }]])
    c.queue.stop().catch(() => {})
  })

  test('none once what was fetched is no longer kept', () => {
    const c = testContext({
      platforms: [fakePlatform({ current: () => ({}) })],
    })
    expect(
      previewView({ ctx: c }, { ...row(null), payload: null }),
    ).toBeUndefined()
    c.queue.stop().catch(() => {})
  })
})
