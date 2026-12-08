// Links previewed without being saved (/p), against a fake Telegram and a
// made-up platform whose fetches the real queue runs.
import { Buffer } from 'node:buffer'
import { count, eq } from 'drizzle-orm'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { addAccount, type AccountsContext } from '#accounts/accounts.ts'
import { captureHandlers } from '#capture/handlers.ts'
import { mediaKey } from '#capture/media-key.ts'
import { submit } from '#capture/submit.ts'
import {
  assets,
  captures,
  collections,
  library,
  linkPreviews,
  submissions,
  telegramDeliveries,
  telegramPreviewChats,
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
import { setStorageChat } from './storage-chat.ts'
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
async function start(
  options: {
    sizes?: Record<string, number>
    platform?: Partial<Platform>
  } = {},
) {
  const fetch = { current: answer }
  const asked: string[] = []
  const media: { method: string; url: string }[] = []
  // Articles at `/a/<id>`: article 900 is post 1's, found with an account.
  const articles: string[] = []
  const platform = fakePlatform({
    current: (req) => {
      asked.push(req.externalId)
      return fetch.current(req)
    },
  })
  ctx = testContext({
    logger: pino({ level: 'silent' }),
    platforms: [
      {
        ...platform,
        articles: {
          providerId: 'session',
          idOf: (url) => /^https:\/\/fake\.test\/a\/(\d+)$/.exec(url)?.[1],
          postURL: (id) => `https://fake.test/p/${id}`,
          post: async (id) => {
            articles.push(id)
            return id === '900' ? '1' : undefined
          },
        },
        ...options.platform,
      },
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
  return { ctx, fetch, asked, media, viewer, articles }
}

const STRANGER = 9
const GROUP = -100
const groupChat = { id: GROUP, type: 'supergroup', title: 'G' }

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

/** A press of a button under message 500 in `chat`. */
function press(from: number, chat: object, data: string) {
  const id = nextId++
  pending.push({
    update_id: id,
    callback_query: {
      id: `q${id}`,
      from: person(from),
      chat_instance: 'c',
      data,
      message: { message_id: 500, date: 0, chat },
    },
  })
}

const calls = (method: string) =>
  telegram.calls.filter((call) => call.method === method)
/** The keyboards the preview's message was given, in order. */
const keyboards = () =>
  calls('editMessageReplyMarkup').map(
    (call) =>
      (
        (typeof call.body.reply_markup === 'string'
          ? JSON.parse(call.body.reply_markup)
          : call.body.reply_markup) as { inline_keyboard: unknown[][] }
      ).inline_keyboard,
  )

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

const previewId = (c: AccountsContext) =>
  c.db.select({ id: linkPreviews.id }).from(linkPreviews).get()!.id

const rows = (c: AccountsContext, table: SQLiteTable) =>
  c.db.select({ n: count() }).from(table).get()!.n

describe('a link without its scheme', { timeout: 15_000 }, () => {
  /** A message whose `links` Telegram marks as it does, scheme or not. */
  function raw(chat: object, from: number, text: string, links: string[]) {
    const id = nextId++
    const entities = links.map((link) => ({
      type: 'url',
      offset: text.indexOf(link),
      length: link.length,
    }))
    if (text.startsWith('/'))
      entities.unshift({ type: 'bot_command', offset: 0, length: 2 })
    pending.push({
      update_id: id,
      message: {
        message_id: id,
        date: 0,
        chat,
        from: person(from),
        text,
        entities,
      },
    })
  }
  const BARE = 'fake.test/p/1'

  test('is previewed after /p, saved when sent, previewed when posted in a group', async () => {
    const { ctx } = await start()
    raw(privateChat(OWNER), OWNER, `/p ${BARE}`, [BARE])
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    expect(shown().at(-1)!.buttons[0]![0]).toEqual({ text: '原帖', url: POST })

    raw(privateChat(OWNER), OWNER, BARE, [BARE])
    await eventually(() => rows(ctx, submissions)).toBe(1)

    ctx.db
      .insert(telegramPreviewChats)
      .values({ chatId: String(GROUP), title: 'G', addedAt: new Date() })
      .run()
    raw(groupChat, VIEWER, `看看 ${BARE}`, [BARE])
    // Posted to the group for everyone.
    await eventually(() =>
      calls('sendRichMessage')
        .filter(
          (call) =>
            call.body.chat_id === String(GROUP) &&
            !call.body.ephemeral_message_parameters,
        )
        .map((call) => readMessage(call.body).text),
    ).toEqual(['Author：\nhello'])
  })

  test('of no platform, after /p, is not taken for no link at all', async () => {
    await start()
    raw(privateChat(OWNER), OWNER, '/p example.test/x', ['example.test/x'])
    await eventually(() => shown().at(-1)?.text).toBe(
      '请发送支持的链接，或使用 /help。',
    )
    send(OWNER, '/p')
    await eventually(() => shown().at(-1)?.text).toBe(
      '请在 /p 后附上要预览的链接。',
    )
  })
})

describe(
  'links of a platform previewed by default',
  { timeout: 15_000 },
  () => {
    test('sent in private are previewed, not saved', async () => {
      const { ctx } = await start({ platform: { linkAction: 'preview' } })
      send(OWNER, POST)
      await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
      expect(shown().at(-1)).toMatchObject({
        buttons: [
          [
            { text: '原帖', url: POST },
            { text: '收藏', callback_data: `/preview_save ${previewId(ctx)}` },
          ],
        ],
      })
      expect(rows(ctx, submissions)).toBe(0)
    })

    test('only previewed when the platform saves nothing', async () => {
      const { ctx } = await start({
        platform: {
          linkAction: 'preview',
          previewOnly: '暂不支持保存此平台的内容。',
        },
      })
      send(OWNER, POST)
      await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
      expect(shown().at(-1)!.buttons).toEqual([[{ text: '原帖', url: POST }]])
      expect(rows(ctx, submissions)).toBe(0)
    })
  },
)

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
      buttons: [
        [
          { text: '原帖', url: POST },
          { text: '收藏', callback_data: `/preview_save ${previewId(ctx)}` },
        ],
      ],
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

  /** A made-up X Article: its cover, then an image within its body. */
  const article: FakeFetch = (req) => ({
    text: `https://x.com/i/article/9${req.externalId}`,
    authorName: 'Author',
    resources: [0, 1].map((n) => ({
      url: `https://m.test/${req.externalId}/${n}.jpg`,
      kind: 'image',
      immutableKey: `image:${req.externalId}:${n}`,
      altText: '',
      sensitive: false,
      purpose: '',
    })),
    graph: postGraph(
      req.externalId,
      {
        article: {
          id: `9${req.externalId}`,
          title: 'A made-up article',
          cover: 0,
          blocks: [
            { type: 'paragraph', text: 'Its opening.' },
            { type: 'image', media: [1] },
            { type: 'heading', level: 1, text: 'A part' },
          ],
        },
      },
      undefined,
      { resourceIndices: [0, 1] },
    ),
  })
  type Block = { type: string; blocks?: Block[] }
  const richOf = (call: { body: Record<string, unknown> }) =>
    JSON.parse(String(call.body.rich_message)) as { blocks: Block[] }
  const folded = (call: { body: Record<string, unknown> }) =>
    richOf(call)
      .blocks.find((b) => b.type === 'details')
      ?.blocks?.map((b) => b.type)

  test('an X Article: its cover, title and opening, the body folded with its image in place', async () => {
    const { fetch, media } = await start()
    fetch.current = article
    send(OWNER, `/p ${POST}`)
    await eventually(() => shown().at(-1)?.text).toBe(
      'Author：\nA made-up article\n\nIts opening.\nA part\n\n全文：\nIts opening.\n\n\n\nA part',
    )
    const edit = telegram.calls.findLast((call) => call.body.rich_message)!
    expect(richOf(edit).blocks.map((b) => b.type)).toEqual([
      'photo',
      'paragraph',
      'paragraph',
      'details',
    ])
    expect(folded(edit)).toEqual(['paragraph', 'photo', 'heading'])
    expect(media.filter((m) => m.method === 'GET').map((m) => m.url)).toEqual([
      'https://m.test/1/0.jpg',
      'https://m.test/1/1.jpg',
    ])
  })

  test('an X Article Telegram takes no image within the text of: sent again without it', async () => {
    const { fetch } = await start()
    fetch.current = article
    const inFold = (call: { body: Record<string, unknown> }) =>
      !!call.body.rich_message && !!folded(call)?.includes('photo')
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : inFold(call)
          ? { error_code: 400, description: 'Bad Request: not allowed' }
          : defaultReply(call)
    send(OWNER, `/p ${POST}`)
    await eventually(() =>
      ctx!.db.select().from(telegramDeliveries).get(),
    ).toMatchObject({ kind: 'preview', state: 'done' })
    const last = telegram.calls.findLast((call) => call.body.rich_message)!
    expect(richOf(last).blocks[0]).toMatchObject({ type: 'photo' })
    expect(folded(last)).toEqual(['paragraph', 'heading'])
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
    await eventually(() => shown().at(-1)?.paragraphs).toEqual([
      'Author：\nhello\n\n文件超过 Telegram 大小限制，请在原帖查看。',
    ])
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
      [
        { text: '原帖', url: POST },
        {
          text: '收藏',
          callback_data: `/preview_save ${ctx.db.select({ id: collections.id }).from(collections).get()!.id}`,
        },
      ],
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

  test('an article’s own link is its post’s, found with the admin’s account', async () => {
    const { ctx, asked, articles } = await start()
    await addAccount(ctx, 'fake', { credential: Buffer.from('secret') })
    send(OWNER, '/p https://fake.test/a/900')
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    expect(asked).toEqual(['1'])
    expect(articles).toEqual(['900'])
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

describe('the 「收藏」 button', { timeout: 15_000 }, () => {
  /** A link previewed in the owner's chat; its preview's id. */
  async function previewed() {
    send(OWNER, `/p ${POST}`)
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    return previewId(ctx!)
  }
  const saveButton = (id: string) => `/preview_save ${id}`
  const source = { text: '原帖', url: POST }

  test('saves the link for whoever presses it, as themselves; only its keyboard says so', async () => {
    const { ctx, asked, viewer, fetch } = await start()
    const id = await previewed()
    const before = shown().length
    // The platform answers once the button says it is saving.
    fetch.current = async (req) => {
      await eventually(() => keyboards().length).toBe(1)
      return answer(req)
    }
    // A bound user, in the group the preview was shown in.
    press(VIEWER, groupChat, saveButton(id))
    // While a save runs its button is looked at every second.
    await eventually(() => rows(ctx, library)).toBe(1)
    await expect
      .poll(() => keyboards().at(-1)?.[0]?.[1], { timeout: 2000 })
      .toMatchObject({
        text: '已收藏 · 在小程序中打开',
        url: expect.stringMatching(/^https:\/\/t\.me\/MiddenBot\?startapp=c_/),
      })
    expect(keyboards()[0]).toEqual([
      [source, { text: '收藏中…', callback_data: '/preview_saving' }],
    ])
    expect(calls('editMessageReplyMarkup')[0]!.body).toMatchObject({
      chat_id: String(GROUP),
      message_id: 500,
    })
    expect(ctx.db.select({ by: library.addedBy }).from(library).all()).toEqual([
      { by: viewer },
    ])
    // A capture of its own, not the preview's data.
    expect(asked).toEqual(['1', '1'])
    // Nothing of the capture is said anywhere.
    expect(shown().length).toBe(before)
    expect(
      ctx.db
        .select({ kind: telegramDeliveries.kind })
        .from(telegramDeliveries)
        .all()
        .map((d) => d.kind),
    ).toEqual(['preview', 'save_button'])
  })

  test('pressing again starts nothing new', async () => {
    const { ctx } = await start()
    const id = await previewed()
    press(OWNER, privateChat(OWNER), saveButton(id))
    await eventually(() => rows(ctx, library)).toBe(1)
    press(OWNER, privateChat(OWNER), saveButton(id))
    await eventually(() => calls('answerCallbackQuery').length).toBe(2)
    expect(rows(ctx, captures)).toBe(1)
  })

  test('someone neither the admin nor bound is told to bind first, and nothing is saved', async () => {
    const { ctx } = await start()
    const id = await previewed()
    press(STRANGER, groupChat, saveButton(id))
    await eventually(
      () => calls('answerCallbackQuery').at(-1)?.body,
    ).toMatchObject({
      text: '先在网页的「设置 → 登录方式」中绑定 Telegram。',
    })
    expect(rows(ctx, captures)).toBe(0)
    expect(calls('editMessageReplyMarkup')).toEqual([])
  })

  test('a capture that fails gives the button back and tells the presser, replying to the preview; pressing again tries again', async () => {
    const { ctx, fetch } = await start()
    const id = await previewed()
    const before = shown().length
    // One the capture gives up on at once (not found is tried again).
    fetch.current = () => {
      throw new FakeFailure(status.PERMISSION_DENIED, '仅关注者可见')
    }
    press(OWNER, privateChat(OWNER), saveButton(id))
    await eventually(() => keyboards().at(-1)).toEqual([
      [source, { text: '收藏', callback_data: saveButton(id) }],
    ])
    await eventually(() => shown().slice(before)).toMatchObject([
      { text: `收藏失败\n输入：${POST}\n仅关注者可见` },
    ])
    const told = telegram.calls.findLast((call) => MESSAGES.has(call.method))!
    expect(told.body).toMatchObject({ chat_id: String(OWNER) })
    expect(JSON.stringify(told.body.reply_parameters)).toContain('500')
    fetch.current = answer
    press(OWNER, privateChat(OWNER), saveButton(id))
    await eventually(() => rows(ctx, library)).toBe(1)
    await eventually(() => keyboards().at(-1)?.[0]?.[1]).toMatchObject({
      text: '已收藏 · 在小程序中打开',
    })
    expect(shown().length).toBe(before + 1)
  })

  test('in a group, the failure is the presser’s alone', async () => {
    const { fetch } = await start()
    const id = await previewed()
    fetch.current = () => {
      throw new FakeFailure(status.PERMISSION_DENIED, '仅关注者可见')
    }
    press(VIEWER, groupChat, saveButton(id))
    await eventually(
      () => telegram.calls.findLast((call) => MESSAGES.has(call.method))?.body,
    ).toMatchObject({
      chat_id: String(GROUP),
      ephemeral_message_parameters: { receiver_user_id: VIEWER },
    })
    expect(
      readMessage(
        telegram.calls.findLast((call) => MESSAGES.has(call.method))!.body,
      ).text,
    ).toBe(`收藏失败\n输入：${POST}\n仅关注者可见`)
  })

  test('a link in the library has the button too, and saves it for the presser', async () => {
    const { ctx, viewer } = await start()
    submit(ctx, { url: POST, userId: adminId(ctx.db) })
    await ctx.queue.drain()
    const collection = ctx.db
      .select({ id: collections.id })
      .from(collections)
      .get()!.id
    send(VIEWER, `/p ${POST}`)
    await eventually(() => shown().at(-1)?.buttons).toEqual([
      [source, { text: '收藏', callback_data: saveButton(collection) }],
    ])
    press(VIEWER, privateChat(VIEWER), saveButton(collection))
    await eventually(() => keyboards().at(-1)?.[0]?.[1]).toMatchObject({
      text: '已收藏 · 在小程序中打开',
    })
    // Asked by the presser.
    expect(
      ctx.db
        .select({ by: submissions.userId })
        .from(submissions)
        .all()
        .map((r) => r.by),
    ).toContain(viewer)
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
    const message = livePreviewMessage({ ctx: c }, view, 'partial', 'p1')
    expect(message.text).toBe('hello\n\n部分内容未能获取')
    expect(message.keyboard).toEqual([
      [
        { text: '原帖', url: POST },
        { text: '收藏', callback_data: '/preview_save p1' },
      ],
    ])
    c.queue.stop().catch(() => {})
  })

  test('a platform only previewed has no 「收藏」, only the original', () => {
    const platform = fakePlatform({ current: () => ({}) })
    const c = testContext({
      platforms: [{ ...platform, previewOnly: '暂不支持保存此平台的内容。' }],
    })
    const view = previewView({ ctx: c }, row([]))!
    expect(
      livePreviewMessage({ ctx: c }, view, 'complete', 'p1').keyboard,
    ).toEqual([[{ text: '原帖', url: POST }]])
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

describe('in groups', { timeout: 15_000 }, () => {
  const BOT = { id: 42, is_bot: true, first_name: 'Midden' }
  /**
   * A group message: a link merely posted, or asked aloud (@Bot, a reply
   * to the bot, a command).
   */
  function say(
    from: number,
    text: string,
    how: { mention?: boolean; replyToBot?: boolean; chat?: object } = {},
  ) {
    const id = nextId++
    const full = how.mention ? `@MiddenBot ${text}` : text
    const entities: { type: string; offset: number; length: number }[] = [
      ...full.matchAll(/https?:\/\/\S+/g),
    ].map((m) => ({ type: 'url', offset: m.index, length: m[0].length }))
    if (how.mention)
      entities.unshift({ type: 'mention', offset: 0, length: 10 })
    if (full.startsWith('/'))
      entities.unshift({
        type: 'bot_command',
        offset: 0,
        length: full.split(' ', 1)[0]!.length,
      })
    pending.push({
      update_id: id,
      message: {
        message_id: id,
        date: 0,
        chat: how.chat ?? groupChat,
        from: person(from),
        text: full,
        entities,
        ...(how.replyToBot
          ? {
              reply_to_message: {
                message_id: 1,
                date: 0,
                chat: groupChat,
                from: BOT,
                text: `Author：\nhello ${POST}`,
              },
            }
          : {}),
      },
    })
    return id
  }
  /** The group's links previewed, as `/preview on` leaves it. */
  const listGroup = (c: AccountsContext) =>
    c.db
      .insert(telegramPreviewChats)
      .values({ chatId: String(GROUP), title: 'G', addedAt: new Date() })
      .run()
  const sends = () =>
    telegram.calls.filter(
      (call) =>
        call.method === 'sendMessage' || call.method === 'sendRichMessage',
    )
  /** Time for anything else to be sent: a message in private, answered. */
  async function settle() {
    const before = shown().length
    send(OWNER, '/p')
    await eventually(() => shown().length).toBe(before + 1)
  }

  test('asked aloud: progress for everyone, replying to the asker, edited into the preview; nothing saved, even for a bound user', async () => {
    const { ctx, fetch } = await start()
    fetch.current = async (req) => {
      await eventually(() => shown().length).toBe(1)
      return answer(req)
    }
    const asked = say(VIEWER, POST, { mention: true })
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    const [progress] = sends()
    expect(progress!.body).toMatchObject({
      chat_id: String(GROUP),
      reply_parameters: { message_id: asked },
    })
    expect(progress!.body).not.toHaveProperty('ephemeral_message_parameters')
    expect(readMessage(progress!.body).text).toBe(`正在获取预览…\n${POST}`)
    expect(shown().at(-1)).toMatchObject({ method: 'editMessageText' })
    expect(rows(ctx, captures)).toBe(0)
    expect(rows(ctx, linkPreviews)).toBe(1)
  })

  test('asked aloud, a failure is everyone’s too, in place of the progress', async () => {
    const { fetch } = await start()
    fetch.current = async () => {
      await eventually(() => sends().length).toBe(1)
      throw new FakeFailure(status.NOT_FOUND, '动态不存在')
    }
    say(OWNER, `/p@MiddenBot ${POST}`)
    await eventually(() => shown().at(-1)).toMatchObject({
      method: 'editMessageText',
      text: `预览失败\n输入：${POST}\n动态不存在`,
    })
    for (const call of sends())
      expect(call.body).not.toHaveProperty('ephemeral_message_parameters')
  })

  test('a reply to the bot asks aloud, for the links of the reply alone', async () => {
    const { ctx } = await start()
    say(VIEWER, '好看', { replyToBot: true })
    say(VIEWER, 'https://fake.test/p/2', { replyToBot: true })
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    expect(
      ctx.db
        .select({ url: linkPreviews.url })
        .from(linkPreviews)
        .all()
        .map((r) => r.url),
    ).toEqual(['https://fake.test/p/2'])
  })

  test('where links are not previewed, a link merely posted, or anyone bound to nobody, gets nothing', async () => {
    const { ctx } = await start()
    say(VIEWER, POST)
    say(STRANGER, POST, { mention: true })
    say(STRANGER, `/p@MiddenBot ${POST}`)
    await settle()
    expect(rows(ctx, linkPreviews)).toBe(0)
    expect(sends().map((c) => c.body.chat_id)).not.toContain(String(GROUP))
  })

  test('an article link posted by someone bound to nobody spends no account: only one already known is its post', async () => {
    const { ctx, asked, articles } = await start()
    await addAccount(ctx, 'fake', { credential: Buffer.from('secret') })
    listGroup(ctx)
    say(STRANGER, 'https://fake.test/a/900')
    await settle()
    expect(articles).toEqual([])
    expect(asked).toEqual([])
    // Once the admin's link found it, anyone's is the post's.
    say(OWNER, 'https://fake.test/a/900')
    await eventually(() => asked).toEqual(['1'])
    const asking = say(STRANGER, 'https://fake.test/a/900', { mention: true })
    await eventually(() =>
      sends().some((c) =>
        JSON.stringify(c.body.reply_parameters ?? '').includes(String(asking)),
      ),
    ).toBe(true)
    expect(articles).toEqual(['900'])
  })

  test('where links are previewed, anyone’s posted link: the progress and a failure theirs alone, the preview everyone’s', async () => {
    const { ctx, fetch } = await start()
    listGroup(ctx)
    // The platform answers once the progress shows.
    fetch.current = async (req) => {
      await eventually(() => sends().length).toBe(1)
      return answer(req)
    }
    const asked = say(STRANGER, POST)
    await eventually(() => shown().at(-1)?.text).toBe('Author：\nhello')
    const [progress, result] = sends()
    expect(progress!.body).toMatchObject({
      chat_id: String(GROUP),
      reply_parameters: { message_id: asked },
      ephemeral_message_parameters: { receiver_user_id: STRANGER },
    })
    expect(result!.body.chat_id).toBe(String(GROUP))
    expect(JSON.parse(String(result!.body.reply_parameters))).toEqual({
      message_id: asked,
    })
    expect(result!.body).not.toHaveProperty('ephemeral_message_parameters')
    // Asked for by nobody bound.
    expect(ctx.db.select().from(linkPreviews).get()?.userId).toBeNull()
    // A failure: the poster's alone.
    fetch.current = async () => {
      await eventually(() => sends().length).toBe(3)
      throw new FakeFailure(status.NOT_FOUND, '动态不存在')
    }
    say(STRANGER, 'https://fake.test/p/2')
    await eventually(() => sends().at(-1)?.body).toMatchObject({
      ephemeral_message_parameters: { receiver_user_id: STRANGER },
    })
    await eventually(
      () => calls('editEphemeralMessageText').at(-1)?.body,
    ).toMatchObject({ chat_id: String(GROUP), receiver_user_id: STRANGER })
    expect(
      readMessage(calls('editEphemeralMessageText').at(-1)!.body).text,
    ).toBe('预览失败\n输入：https://fake.test/p/2\n动态不存在')
    // Asked aloud by someone bound to nobody: in the open.
    fetch.current = answer
    const aloud = say(STRANGER, 'https://fake.test/p/3', { mention: true })
    await eventually(
      () =>
        ctx.db
          .select()
          .from(telegramDeliveries)
          .where(eq(telegramDeliveries.replyTo, aloud))
          .get()?.state,
    ).toBe('done')
    expect(
      ctx.db
        .select()
        .from(telegramDeliveries)
        .where(eq(telegramDeliveries.replyTo, aloud))
        .get(),
    ).toMatchObject({ group: false, receiverId: null })
    expect(sends().at(-1)!.body).not.toHaveProperty(
      'ephemeral_message_parameters',
    )
  })

  test('a link posted again within a day is passed over, unless asked for or posted by the admin; unsupported links say nothing', async () => {
    const { ctx } = await start()
    listGroup(ctx)
    const deliveries = () => rows(ctx, telegramDeliveries)
    say(STRANGER, `${POST} https://elsewhere.test/x`)
    await eventually(deliveries).toBe(1)
    say(VIEWER, POST)
    await settle()
    expect(deliveries()).toBe(1)
    say(VIEWER, POST, { mention: true })
    await eventually(deliveries).toBe(2)
    say(OWNER, POST)
    await eventually(deliveries).toBe(3)
  })

  test('past the group’s limits, a posted link gets nothing, one asked aloud is told so; the admin is not counted', async () => {
    const { ctx } = await start()
    listGroup(ctx)
    const deliveries = () => rows(ctx, telegramDeliveries)
    // Five a member, in ten minutes.
    for (let i = 1; i <= 5; i++) say(STRANGER, `https://fake.test/p/${i}`)
    await eventually(deliveries).toBe(5)
    say(STRANGER, 'https://fake.test/p/6')
    say(STRANGER, 'https://fake.test/p/7', { mention: true })
    const busy = () =>
      sends().find(
        (c) => readMessage(c.body).text === '本群预览太频繁，请稍后再试。',
      )
    await eventually(() => busy()?.body.chat_id).toBe(String(GROUP))
    expect(busy()!.body).not.toHaveProperty('ephemeral_message_parameters')
    expect(deliveries()).toBe(5)
    say(OWNER, 'https://fake.test/p/8')
    await eventually(deliveries).toBe(6)
  })

  test('/preview, by the admin in the group: every answer theirs alone, with how to let the bot read members’ messages when it cannot', async () => {
    const { ctx } = await start()
    let status = 'member'
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'getChatMember'
          ? { result: { status, user: BOT } }
          : defaultReply(call)
    const theirs = { ephemeral_message_parameters: { receiver_user_id: OWNER } }
    say(OWNER, '/preview@MiddenBot on')
    await eventually(() => sends().at(-1)?.body).toMatchObject({
      chat_id: String(GROUP),
      ...theirs,
    })
    expect(readMessage(sends().at(-1)!.body).text).toBe(
      '本群已开启链接预览：Fake 链接会得到预览，不会保存。\n\nBot 看不到成员的消息：把 Bot 设为本群管理员（不需要任何权限）；或在 BotFather 中 /setprivacy → Disable，再把 Bot 移出、重新加入本群。',
    )
    expect(calls('getChatMember')[0]!.body).toMatchObject({
      chat_id: GROUP,
      user_id: 42,
    })
    expect(ctx.db.select().from(telegramPreviewChats).all()).toMatchObject([
      { chatId: String(GROUP), title: 'G', hidden: true },
    ])
    // Made the group's admin: nothing more to do.
    status = 'administrator'
    say(OWNER, '/preview@MiddenBot on')
    await eventually(() => readMessage(sends().at(-1)!.body).text).toBe(
      '本群已开启链接预览：Fake 链接会得到预览，不会保存。',
    )
    expect(sends().at(-1)!.body).toMatchObject(theirs)
    expect(ctx.db.select().from(telegramPreviewChats).get()?.hidden).toBe(false)
    say(OWNER, '/preview@MiddenBot')
    await eventually(() => readMessage(sends().at(-1)!.body).text).toBe(
      '本群已开启链接预览。',
    )
    expect(sends().at(-1)!.body).toMatchObject(theirs)
    // Nobody else's: the generic answer, theirs alone.
    say(VIEWER, '/preview@MiddenBot off')
    await eventually(() => sends().at(-1)?.body).toMatchObject({
      ephemeral_message_parameters: { receiver_user_id: VIEWER },
    })
    expect(readMessage(sends().at(-1)!.body).text).toBe(
      '操作失败，使用 /help 查看用法。',
    )
    expect(rows(ctx, telegramPreviewChats)).toBe(1)
    say(OWNER, '/preview@MiddenBot off')
    await eventually(() => readMessage(sends().at(-1)!.body).text).toBe(
      '本群已关闭链接预览。',
    )
    expect(sends().at(-1)!.body).toMatchObject(theirs)
    expect(rows(ctx, telegramPreviewChats)).toBe(0)
    // Nothing the group sees.
    expect(sends().filter((c) => !c.body.ephemeral_message_parameters)).toEqual(
      [],
    )
    // Only in a group.
    send(OWNER, '/preview on')
    await eventually(() => shown().at(-1)?.text).toBe('请在群组中使用此命令。')
  })

  test('a bare command in the group is the bot’s: /preview, /p; another bot’s is not', async () => {
    const { ctx } = await start()
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'getChatMember'
          ? { result: { status: 'administrator', user: BOT } }
          : defaultReply(call)
    say(OWNER, '/preview on')
    await eventually(() => readMessage(sends().at(-1)?.body ?? {}).text).toBe(
      '本群已开启链接预览：Fake 链接会得到预览，不会保存。',
    )
    expect(rows(ctx, telegramPreviewChats)).toBe(1)
    // `settle` asks in private: only what the group got counts.
    const toGroup = () =>
      sends().filter((c) => c.body.chat_id === String(GROUP)).length
    const answered = toGroup()
    say(OWNER, '/preview@OtherBot off')
    say(OWNER, '/start')
    await settle()
    expect(toGroup()).toBe(answered)
    expect(rows(ctx, telegramPreviewChats)).toBe(1)
    say(STRANGER, `/p ${POST}`)
    await eventually(() => rows(ctx, telegramDeliveries)).toBe(1)
  })

  test('/preview answers Telegram takes no ephemeral message for go to the admin’s private chat, naming the group; never to the group', async () => {
    const { ctx } = await start()
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.body.ephemeral_message_parameters
          ? { error_code: 400, description: 'Bad Request: not allowed' }
          : call.method === 'getChatMember'
            ? { result: { status: 'member', user: BOT } }
            : defaultReply(call)
    const privately = () =>
      sends().filter((c) => String(c.body.chat_id) === String(OWNER))
    say(OWNER, '/preview@MiddenBot on')
    await eventually(() => privately().length).toBe(1)
    expect(readMessage(privately()[0]!.body).text).toBe(
      '「G」已开启链接预览：Fake 链接会得到预览，不会保存。\n\nBot 看不到成员的消息：把 Bot 设为「G」管理员（不需要任何权限）；或在 BotFather 中 /setprivacy → Disable，再把 Bot 移出、重新加入「G」。',
    )
    expect(rows(ctx, telegramPreviewChats)).toBe(1)
    say(OWNER, '/preview@MiddenBot off')
    await eventually(() => privately().length).toBe(2)
    expect(readMessage(privately()[1]!.body).text).toBe('「G」已关闭链接预览。')
    say(OWNER, '/preview@MiddenBot')
    await eventually(() => privately().length).toBe(3)
    expect(readMessage(privately()[2]!.body).text).toBe(
      '「G」未开启链接预览，发送 /preview on 开启。',
    )
    expect(
      sends().filter(
        (c) =>
          String(c.body.chat_id) === String(GROUP) &&
          !c.body.ephemeral_message_parameters,
      ),
    ).toEqual([])
  })

  const membership = (old: string, now: string, from = OWNER) =>
    pending.push({
      update_id: nextId++,
      my_chat_member: {
        chat: groupChat,
        from: person(from),
        date: 0,
        old_chat_member: { status: old, user: BOT },
        new_chat_member: { status: now, user: BOT },
      },
    })

  test('made the group’s admin, the bot reads members’ messages; gone from it, its previews are off, the admin told; added again by the admin, how to turn them on', async () => {
    const { ctx } = await start()
    listGroup(ctx)
    ctx.db.update(telegramPreviewChats).set({ hidden: true }).run()
    const toOwner = () =>
      sends()
        .filter((c) => String(c.body.chat_id) === String(OWNER))
        .map((c) => readMessage(c.body).text)
        .filter((text) => text.startsWith('Bot '))
    membership('member', 'administrator')
    await eventually(
      () => ctx.db.select().from(telegramPreviewChats).get()?.hidden,
    ).toBe(false)
    membership('administrator', 'kicked', VIEWER)
    await eventually(toOwner).toEqual([
      'Bot 已离开「G」，这个群的链接预览已关闭。',
    ])
    expect(rows(ctx, telegramPreviewChats)).toBe(0)
    membership('kicked', 'member')
    await eventually(() => toOwner().at(-1)).toBe(
      'Bot 已加入「G」：在群里发送 /preview on 开启链接预览。',
    )
    // Someone else adding it: the admin is not told.
    membership('member', 'left', VIEWER)
    membership('left', 'member', VIEWER)
    await settle()
    expect(toOwner()).toHaveLength(2)
  })

  test('a group become a supergroup keeps its previews', async () => {
    const { ctx } = await start()
    ctx.db
      .insert(telegramPreviewChats)
      .values({ chatId: '-5', title: 'G', addedAt: new Date() })
      .run()
    pending.push({
      update_id: nextId++,
      message: {
        message_id: nextId++,
        date: 0,
        chat: { id: -5, type: 'group', title: 'G' },
        from: person(OWNER),
        migrate_to_chat_id: -1005,
      },
    })
    await eventually(
      () => ctx.db.select().from(telegramPreviewChats).get()?.chatId,
    ).toBe('-1005')
  })
})

describe('inline mode', { timeout: 15_000 }, () => {
  function inline(from: number, query: string) {
    const id = nextId++
    pending.push({
      update_id: id,
      inline_query: { id: `i${id}`, from: person(from), query, offset: '' },
    })
    return `i${id}`
  }
  interface Answer {
    results: {
      id: string
      title: string
      description?: string
      input_message_content: Record<string, unknown>
      reply_markup?: { inline_keyboard: unknown[][] }
    }[]
    cache_time?: number
    button?: unknown
  }
  async function answered(id: string): Promise<Answer> {
    const find = () =>
      calls('answerInlineQuery').findLast(
        (call) => call.body.inline_query_id === id,
      )
    await eventually(find).toBeDefined()
    const body = find()!.body
    return {
      ...body,
      results: (typeof body.results === 'string'
        ? JSON.parse(body.results)
        : body.results) as Answer['results'],
    } as Answer
  }
  /** A result `from` picked, now inline message `messageId`. */
  function choose(from: number, resultId: string, messageId: string) {
    const id = nextId++
    pending.push({
      update_id: id,
      chosen_inline_result: {
        result_id: resultId,
        from: person(from),
        query: '',
        inline_message_id: messageId,
      },
    })
  }
  /** A press of a button under inline message `messageId`. */
  function pressInline(from: number, messageId: string, data: string) {
    const id = nextId++
    pending.push({
      update_id: id,
      callback_query: {
        id: `q${id}`,
        from: person(from),
        chat_instance: 'c',
        data,
        inline_message_id: messageId,
      },
    })
  }
  const source = { text: '原帖', url: POST }
  const markup = (body: Record<string, unknown>) =>
    (typeof body.reply_markup === 'string'
      ? JSON.parse(body.reply_markup)
      : body.reply_markup) as { inline_keyboard: unknown[][] }

  test('a link not in the library: its preview, as /p shows it, with the same buttons; nothing saved', async () => {
    const { ctx } = await start()
    const result = (await answered(inline(VIEWER, POST))).results
    const id = previewId(ctx)
    expect(result).toHaveLength(1)
    // Telegram lacks its image: marked to get it once chosen.
    expect(result[0]).toMatchObject({
      id: `p:${id}:media`,
      title: 'Author：hello',
      reply_markup: {
        inline_keyboard: [
          [source, { text: '收藏', callback_data: `/preview_save ${id}` }],
        ],
      },
    })
    expect(readMessage({ ...result[0]!.input_message_content }).text).toBe(
      'Author：\nhello',
    )
    for (const table of [collections, library, captures, assets])
      expect(rows(ctx, table)).toBe(0)
    // Asked again: the same preview, not fetched again.
    await answered(inline(VIEWER, POST))
    expect(rows(ctx, linkPreviews)).toBe(1)
  })

  test('a preview chosen without its media: stored silently, then the message edited with them', async () => {
    const { ctx } = await start()
    // Made-up storage chat.
    setStorageChat(ctx.db, {
      id: '-1001234567890',
      type: 'channel',
      title: '存图',
    })
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'sendPhoto'
          ? {
              result: {
                message_id: 9,
                date: 0,
                chat: { id: -1001234567890, type: 'channel' },
                photo: [{ file_id: 'stored-1', width: 1, height: 1 }],
              },
            }
          : defaultReply(call)
    const [result] = (await answered(inline(OWNER, POST))).results
    expect(result!.id).toBe(`p:${previewId(ctx)}:media`)
    choose(OWNER, result!.id, 'inline-1')
    await eventually(() => calls('editMessageText').at(-1)?.body).toMatchObject(
      { inline_message_id: 'inline-1' },
    )
    // An upload is a form: its fields are strings.
    expect(calls('sendPhoto')[0]!.body).toMatchObject({
      chat_id: '-1001234567890',
      disable_notification: 'true',
    })
    const rich = calls('editMessageText').at(-1)!.body.rich_message as {
      blocks: { type: string }[]
    }
    expect(rich.blocks.map((b) => b.type)).toEqual(['photo', 'paragraph'])
    expect(JSON.stringify(rich)).toContain('stored-1')
  })

  test('a preview slower than the answer: a placeholder, filled in once chosen', async () => {
    const { ctx, fetch } = await start()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    fetch.current = async (req) => {
      await held
      return answer(req)
    }
    const placeholder = await answered(inline(OWNER, POST))
    const id = previewId(ctx)
    expect(placeholder.cache_time).toBe(0)
    expect(placeholder.results).toMatchObject([
      {
        id: `p:${id}:fill`,
        title: `预览：${POST}`,
        description: '选中后补全',
        input_message_content: { message_text: POST },
        reply_markup: {
          inline_keyboard: [
            [source, { text: '收藏', callback_data: `/preview_save ${id}` }],
          ],
        },
      },
    ])
    choose(OWNER, `p:${id}:fill`, 'inline-1')
    release()
    // No storage chat: the preview without its image.
    await eventually(() => calls('editMessageText').at(-1)?.body).toMatchObject(
      { inline_message_id: 'inline-1' },
    )
    const edit = calls('editMessageText').at(-1)!.body
    expect(readMessage(edit)).toMatchObject({
      rich: true,
      text: 'Author：\nhello',
    })
    expect(markup(edit).inline_keyboard).toEqual([
      [source, { text: '收藏', callback_data: `/preview_save ${id}` }],
    ])
  })

  test('a placeholder whose preview fails says why, with the link', async () => {
    const { ctx, fetch } = await start()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    fetch.current = async () => {
      await held
      throw new FakeFailure(status.NOT_FOUND, 'gone', { kind: 'not_found' })
    }
    await answered(inline(OWNER, POST))
    choose(OWNER, `p:${previewId(ctx)}:fill`, 'inline-1')
    release()
    await eventually(() => calls('editMessageText').at(-1)?.body).toMatchObject(
      { inline_message_id: 'inline-1' },
    )
    const edit = calls('editMessageText').at(-1)!.body
    expect(String(edit.text)).toMatch(
      /^预览失败\n输入：https:\/\/fake\.test\/p\/1\n/,
    )
    expect(markup(edit).inline_keyboard).toEqual([[source]])
  })

  describe('a video Telegram lacks', () => {
    const VIDEO = 'https://m.test/1/0.mp4'
    const STORE = '-1001234567890'
    /** The post with one video, its media at `m.test`. */
    const withVideo: FakeFetch = (req) => ({
      ...answer(req),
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
        },
      ],
    })
    /** The storage chat, and Telegram storing a video there, or failing. */
    function storing(ok = true) {
      setStorageChat(ctx!.db, { id: STORE, type: 'channel', title: '存图' })
      telegram.reply = (call) =>
        call.method === 'getUpdates'
          ? { result: pending.splice(0) }
          : call.method === 'sendVideo'
            ? ok
              ? {
                  result: {
                    message_id: 9,
                    date: 0,
                    chat: { id: Number(STORE), type: 'channel' },
                    video: {
                      file_id: 'stored-video',
                      file_unique_id: 'u',
                      width: 1280,
                      height: 720,
                      duration: 1,
                    },
                  },
                }
              : { error_code: 500, description: 'Internal Server Error' }
            : defaultReply(call)
    }
    const edits = () =>
      calls('editMessageText').map((call) => ({
        paragraphs: readMessage(call.body).paragraphs,
        video: JSON.stringify(call.body).includes('stored-video'),
      }))

    test('says it is on its way; once stored, the message has it and says no more', async () => {
      const { ctx, fetch } = await start()
      fetch.current = withVideo
      storing()
      const [result] = (await answered(inline(OWNER, POST))).results
      expect(result!.id).toBe(`p:${previewId(ctx)}:media`)
      expect(
        readMessage({ ...result!.input_message_content }).paragraphs,
      ).toEqual(['Author：\nhello\n\n正在获取视频…'])
      choose(OWNER, result!.id, 'inline-1')
      await eventually(edits).toEqual([
        { paragraphs: ['Author：\nhello'], video: true },
      ])
    })

    test('one that fails to upload, or with no storage chat, is said not to have gone', async () => {
      const { fetch } = await start()
      fetch.current = withVideo
      const [result] = (await answered(inline(OWNER, POST))).results
      choose(OWNER, result!.id, 'inline-1')
      await eventually(edits).toEqual([
        {
          paragraphs: ['Author：\nhello\n\n视频未能发送，请在原帖查看。'],
          video: false,
        },
      ])

      storing(false)
      choose(OWNER, result!.id, 'inline-2')
      await eventually(() => calls('editMessageText').length).toBe(2)
      expect(calls('sendVideo')).toHaveLength(1)
      expect(edits().at(-1)!.paragraphs).toEqual([
        'Author：\nhello\n\n视频未能发送，请在原帖查看。',
      ])
    })

    test('one too large for Telegram is said to be so', async () => {
      const { fetch } = await start({ sizes: { [VIDEO]: 60_000_000 } })
      fetch.current = withVideo
      storing()
      const [result] = (await answered(inline(OWNER, POST))).results
      choose(OWNER, result!.id, 'inline-1')
      await eventually(edits).toEqual([
        {
          paragraphs: [
            'Author：\nhello\n\n文件超过 Telegram 大小限制，请在原帖查看。',
          ],
          video: false,
        },
      ])
      expect(calls('sendVideo')).toEqual([])
    })

    test('a placeholder filled in says so too while the video is stored', async () => {
      const { ctx, fetch } = await start()
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      fetch.current = async (req) => {
        await held
        return withVideo(req)
      }
      storing()
      await answered(inline(OWNER, POST))
      choose(OWNER, `p:${previewId(ctx)}:fill`, 'inline-1')
      release()
      await eventually(edits).toEqual([
        { paragraphs: ['Author：\nhello\n\n正在获取视频…'], video: false },
        { paragraphs: ['Author：\nhello'], video: true },
      ])
    })
  })

  test('「收藏」 under an inline message saves for the presser and follows on that message', async () => {
    const { ctx, viewer } = await start()
    await answered(inline(VIEWER, POST))
    const id = previewId(ctx)
    pressInline(VIEWER, 'inline-1', `/preview_save ${id}`)
    await eventually(() => rows(ctx, library)).toBe(1)
    expect(ctx.db.select({ by: library.addedBy }).from(library).all()).toEqual([
      { by: viewer },
    ])
    await expect
      .poll(
        () => {
          const edit = calls('editMessageReplyMarkup').at(-1)?.body
          return edit && [edit.inline_message_id, markup(edit).inline_keyboard]
        },
        { timeout: 5000 },
      )
      .toEqual([
        'inline-1',
        [
          [
            source,
            {
              text: '已收藏 · 在小程序中打开',
              url: expect.stringMatching(
                /^https:\/\/t\.me\/MiddenBot\?startapp=c_/,
              ),
            },
          ],
        ],
      ])
    // Someone unbound: told to bind, nothing saved.
    pressInline(STRANGER, 'inline-1', `/preview_save ${id}`)
    await eventually(
      () => calls('answerCallbackQuery').at(-1)?.body,
    ).toMatchObject({ text: '先在网页的「设置 → 登录方式」中绑定 Telegram。' })
    expect(rows(ctx, captures)).toBe(1)
  })

  test('a link no platform takes, or a preview refused, has no result; past a person’s limit, neither', async () => {
    const { ctx } = await start()
    expect(
      (await answered(inline(VIEWER, 'https://elsewhere.test/x'))).results,
    ).toEqual([])
    expect(rows(ctx, linkPreviews)).toBe(0)
    // Twenty new links in ten minutes for a bound user; the admin is not counted.
    for (let i = 1; i <= 20; i++)
      await answered(inline(VIEWER, `https://fake.test/p/${i}`))
    expect(
      await answered(inline(VIEWER, 'https://fake.test/p/21')),
    ).toMatchObject({
      results: [],
      cache_time: 0,
      button: { text: '预览太频繁，请稍后再试。', start_parameter: 'preview' },
    })
    expect(rows(ctx, linkPreviews)).toBe(20)
    // One already fetched is no new fetch.
    expect(
      (await answered(inline(VIEWER, 'https://fake.test/p/3'))).results,
    ).toHaveLength(1)
    expect(
      (await answered(inline(OWNER, 'https://fake.test/p/21'))).results,
    ).toHaveLength(1)
  })
})
