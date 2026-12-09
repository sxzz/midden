// The bot against a fake Telegram: whom it answers, in which chats, with
// which commands and buttons. It captures, helps sign in and notifies;
// viewing and managing the library is the web app's.
import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
import { GrammyError, HttpError } from 'grammy'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { storeAccount, type AccountsContext } from '#accounts/accounts.ts'
import { captureHandlers } from '#capture/handlers.ts'
import { submit } from '#capture/submit.ts'
import {
  captures,
  collections,
  library,
  loginTokens,
  passkeyTokens,
  telegramDeliveries,
  telegramMedia,
  telegramPreviewChats,
  xArticlePosts,
} from '#db/schema.ts'
import { getCollection } from '#library/read.ts'
import { createShare, setShareSlug } from '#library/shares.ts'
import { encodeCredential } from '#platforms/telegram/credential.ts'
import {
  createTelegramPlatform,
  TELEGRAM_PROVIDER,
} from '#platforms/telegram/index.ts'
import {
  CREDENTIAL,
  FakeTelegram as FakeMtproto,
  SELF,
} from '#platforms/telegram/test-fixtures.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import {
  defaultReply,
  FakeTelegram,
  readMessage,
  type TelegramCall,
} from '#testing/fake-telegram.ts'
import { addUser } from '#testing/users.ts'
import { bindAccount } from '#users/telegram.ts'
import { adminId } from '#users/users.ts'
import { loggedFailure } from './bot.ts'
import { launchBot, type BotHandle } from './launch.ts'
import { loginStartParam } from './login-start.ts'
import { setStorageChat, trackedChats } from './storage-chat.ts'

const OWNER = 7
const VIEWER = 8
const STRANGER = 9
const GROUP = -100
/** A made-up storage channel. */
const STORE = '-1001234567890'
const WEB = 'https://midden.test/'

let telegram: FakeTelegram
let bot: BotHandle | undefined
let ctx: AccountsContext | undefined
/** Updates the fake hands out at the next getUpdates. */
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
  openGate()
  await bot?.stop()
  bot = undefined
  await ctx?.queue.stop()
  ctx = undefined
  await telegram.stop()
})

/** Captures of the fake platform wait for it: their progress shows. */
let gate: Promise<object> = Promise.resolve({})
let openGate = () => {}
function closeGate() {
  gate = new Promise((resolve) => {
    openGate = () => resolve({})
  })
}

/** What the bot logged, one JSON line each. */
let logged: string[] = []

async function start(
  options: {
    telegram?: boolean
    capture?: boolean
    /** Each captured post's images. */
    images?: number
    /** Its one medium a video instead. */
    video?: boolean
  } = {},
) {
  logged = []
  const images = Array.from({ length: options.images ?? 0 }, (_, i) => i)
  ctx = testContext({
    ...(images.length
      ? {
          fetch: async (input: string | URL | Request) =>
            // A JPEG's (or an MP4's) first bytes, and something of each
            // medium's own.
            new Response(
              Buffer.concat([
                options.video
                  ? Buffer.concat([
                      Buffer.from([0, 0, 0, 0x18]),
                      Buffer.from('ftypmp42'),
                    ])
                  : Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
                Buffer.from(String(input)),
              ]),
            ),
        }
      : {}),
    logger: pino({ level: 'debug' }, { write: (line) => logged.push(line) }),
    // Telegram channels to capture, read through a made-up account.
    ...(options.telegram
      ? {
          platforms: [createTelegramPlatform({ connector: new FakeMtproto() })],
        }
      : {}),
    // Posts of a made-up platform, captured for real by the queue.
    ...(options.capture
      ? {
          platforms: [
            fakePlatform({
              current: async (req) => ({
                ...(await gate),
                text: 'hello',
                authorName: 'Author',
                resources: images.map((i) => ({
                  url: `https://m.test/${req.externalId}/${i}.${options.video ? 'mp4' : 'jpg'}`,
                  kind: options.video ? 'video' : 'image',
                  immutableKey: '',
                  altText: '',
                  sensitive: false,
                  purpose: '',
                })),
                graph: postGraph(req.externalId, {}, undefined, {
                  resourceIndices: images,
                }),
              }),
            }),
          ],
          handlers: captureHandlers,
        }
      : {}),
  })
  if (options.capture) ctx.queue.start()
  if (options.telegram)
    storeAccount(
      ctx,
      'telegram',
      TELEGRAM_PROVIDER,
      encodeCredential(CREDENTIAL),
      { accountId: SELF.id, username: SELF.username },
    )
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
  expect(bot.state()).toBe('running')
  return { viewer }
}

const person = (id: number) => ({ id, is_bot: false, first_name: 'P' })
const privateChat = (id: number) => ({ id, type: 'private', first_name: 'P' })
const groupChat = { id: GROUP, type: 'supergroup', title: 'G' }

/** A message from `from` in `chat`; a command addressed by entity. */
function send(from: number, chat: object, text: string, mention = false) {
  const id = nextId++
  pending.push({
    update_id: id,
    message: {
      message_id: id,
      date: 0,
      chat,
      from: person(from),
      text,
      ...(mention
        ? {
            entities: [{ type: 'bot_command', offset: 0, length: text.length }],
          }
        : {}),
    },
  })
  return id
}

function press(from: number, chat: object, data: string) {
  const id = nextId++
  pending.push({
    update_id: id,
    callback_query: {
      id: `q${id}`,
      from: person(from),
      chat_instance: 'c',
      data,
      message: { message_id: 1000 + id, date: 0, chat },
    },
  })
}

const calls = (method: string) =>
  telegram.calls.filter((call) => call.method === method)
const SENDS = new Set(['sendMessage', 'sendRichMessage'])
/** The messages the bot sent, rich or plain, as people read them. */
const sent = () =>
  telegram.calls
    .filter((call) => SENDS.has(call.method))
    .map((call): Record<string, unknown> & ReturnType<typeof readMessage> => ({
      method: call.method,
      ...call.body,
      ...readMessage(call.body),
    }))

/** Waits until Telegram has had `count` calls of `method`. */
async function until(method: string, count: number) {
  await expect.poll(() => calls(method).length).toBeGreaterThanOrEqual(count)
}

/** Waits until the bot has sent `count` messages. */
async function untilSent(count: number) {
  await expect.poll(() => sent().length).toBeGreaterThanOrEqual(count)
}

const scopeOf = (call: TelegramCall) => call.body.scope
const names = (call: TelegramCall) =>
  (call.body.commands as { command: string }[]).map((c) => c.command)

describe('the bot', () => {
  test('each person sees only their commands; nobody else any', async () => {
    await start()
    // The admin's chat, then no commands in the wider scopes.
    const [admin] = calls('setMyCommands')
    expect(scopeOf(admin!)).toEqual({ type: 'chat', chat_id: OWNER })
    expect(names(admin!)).toEqual([
      'start',
      'save',
      'p',
      'usage',
      'passkey',
      'login',
      'help',
    ])
    expect(calls('deleteMyCommands').map(scopeOf)).toEqual([
      { type: 'default' },
      { type: 'all_private_chats' },
      { type: 'all_group_chats' },
    ])
    // A bound user's chat, once the bot runs.
    await until('setMyCommands', 2)
    const viewer = calls('setMyCommands')[1]!
    expect(scopeOf(viewer)).toEqual({ type: 'chat', chat_id: VIEWER })
    expect(names(viewer)).toEqual([
      'start',
      'save',
      'p',
      'usage',
      'passkey',
      'login',
      'help',
    ])
    // In private, nothing is ephemeral.
    expect(JSON.stringify(viewer.body)).not.toContain('is_ephemeral')
    // The admin, and a bound user, in a group once they write there.
    send(OWNER, groupChat, '/help@MiddenBot', true)
    await until('setMyCommands', 3)
    const member = calls('setMyCommands')[2]!
    expect(scopeOf(member)).toEqual({
      type: 'chat_member',
      chat_id: GROUP,
      user_id: OWNER,
    })
    expect(names(member)).toEqual(['p', 'preview', 'usage', 'help'])
    // Help is for the asker alone: the group does not see their /help.
    expect(member.body.commands).toEqual([
      { command: 'p', description: '预览链接（不保存）' },
      {
        command: 'preview',
        description: '开关本群的链接预览',
        is_ephemeral: true,
      },
      { command: 'usage', description: '查看收藏库统计' },
      { command: 'help', description: '查看使用帮助', is_ephemeral: true },
    ])
    send(VIEWER, groupChat, '/help@MiddenBot', true)
    await until('setMyCommands', 4)
    const theirs = calls('setMyCommands')[3]!
    expect(scopeOf(theirs)).toEqual({
      type: 'chat_member',
      chat_id: GROUP,
      user_id: VIEWER,
    })
    expect(names(theirs)).toEqual(['p', 'usage', 'help'])
  })

  test('in private: the admin, a bound user, anyone else once per message', async () => {
    await start()
    send(OWNER, privateChat(OWNER), '/help')
    await untilSent(1)
    send(VIEWER, privateChat(VIEWER), '/help')
    await untilSent(2)
    send(VIEWER, privateChat(VIEWER), 'https://x.com/a/status/1')
    await untilSent(3)
    send(STRANGER, privateChat(STRANGER), '/start')
    send(STRANGER, privateChat(STRANGER), 'https://x.com/a/status/1')
    await untilSent(5)
    const [owner, viewer, save, ...stranger] = sent()
    expect(owner!.text).toContain('/usage — 查看收藏库统计')
    // Rich messages, the buttons under them.
    expect(owner!.rich).toBe(true)
    expect(owner!.buttons).toEqual([
      [{ text: '打开小程序', url: 'https://t.me/MiddenBot?startapp' }],
    ])
    expect(viewer!.text).toBe(
      '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。\n/start — 开始使用\n/save — 保存动态\n/p — 预览链接（不保存）\n/usage — 查看收藏库统计\n/passkey — 添加网页登录的通行密钥\n/login — 在浏览器中登录\n/help — 查看使用帮助',
    )
    // They save as the admin does: its progress in their own chat.
    expect(save).toMatchObject({
      chat_id: String(VIEWER),
      text: expect.stringContaining('https://x.com/a/status/1'),
    })
    expect(stranger).toHaveLength(2)
    for (const reply of stranger) {
      expect(reply).toMatchObject({
        chat_id: String(STRANGER),
        text: '先在网页的「设置 → 登录方式」中绑定 Telegram。',
        buttons: [
          [{ text: '打开设置', url: 'https://midden.test/settings/login' }],
        ],
      })
    }
  })

  test('/start login_<id>, as the login page’s link sends it, answers with that domain’s login link', async () => {
    await start()
    const param = loginStartParam('https://midden.test')
    send(VIEWER, privateChat(VIEWER), `/start ${param}`)
    await untilSent(1)
    send(STRANGER, privateChat(STRANGER), `/start ${param}`)
    await untilSent(2)
    send(VIEWER, privateChat(VIEWER), '/start login_unknown')
    await untilSent(3)
    const [viewer, stranger, unknown] = sent()
    expect(viewer).toMatchObject({
      chat_id: String(VIEWER),
      text: '登录 midden.test，10 分钟内有效，只能用一次。',
    })
    const keyboard = viewer!.buttons as { text: string; url: string }[][]
    expect(keyboard).toHaveLength(1)
    expect(keyboard[0]).toHaveLength(1)
    expect(keyboard[0]![0]!.url).toMatch(
      /^https:\/\/midden\.test\/login#[A-Za-z\d]{43}$/,
    )
    // Not bound: where to bind, and no link.
    expect(stranger!.text).toBe(
      '先在网页的「设置 → 登录方式」中绑定 Telegram。',
    )
    expect(unknown!.text).toBe(
      '无法识别要登录的网页地址，请从网页的登录页重新打开。',
    )
  })

  test('a link reply Telegram refuses leaves no token in the log, and no link behind', async () => {
    await start()
    const refuse = (reply: object) => {
      telegram.reply = (call) =>
        call.method === 'getUpdates'
          ? { result: pending.splice(0) }
          : call.method === 'sendMessage' || call.method === 'sendRichMessage'
            ? (reply as never)
            : defaultReply(call)
    }
    // Rich, then plain where Telegram refused the rich one: the same links.
    const tokensSent = () => [
      ...new Set(
        sent().flatMap((body) =>
          body.buttons.flat().map((button) => button.url!.split('#', 2)[1]!),
        ),
      ),
    ]
    const failures = () =>
      logged
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.msg === 'telegram update failed')
    // A button it does not take, then too many requests.
    refuse({ error_code: 400, description: 'Bad Request: BUTTON_URL_INVALID' })
    send(VIEWER, privateChat(VIEWER), '/login')
    await expect.poll(() => failures().length).toBe(1)
    refuse({
      error_code: 429,
      description: 'Too Many Requests: retry after 5',
      parameters: { retry_after: 5 },
    })
    send(VIEWER, privateChat(VIEWER), '/passkey')
    await expect.poll(() => failures().length).toBe(2)
    const tokens = tokensSent()
    expect(tokens).toHaveLength(2)
    for (const token of tokens) expect(token).toMatch(/^[\w-]{43}$/)
    // The log says what failed and nothing of what was sent.
    expect(
      failures().map(({ method, error_code }) => [method, error_code]),
    ).toEqual([
      // Refused rich, then plain too.
      ['sendMessage', 400],
      // Asked to wait: not sent plain either.
      ['sendRichMessage', 429],
    ])
    const everything = logged.join('\n')
    for (const token of tokens) expect(everything).not.toContain(token)
    expect(everything).not.toMatch(/\/(login|passkey)#/)
    expect(everything).not.toContain('reply_markup')
    expect(everything).not.toContain('rich_message')
    // And the links nobody got are gone.
    expect(ctx!.db.select().from(loginTokens).all()).toEqual([])
    expect(ctx!.db.select().from(passkeyTokens).all()).toEqual([])
  })

  test('a failure is logged by its method, code and description alone', () => {
    const payload = {
      chat_id: 1,
      reply_markup: { inline_keyboard: [[{ url: 'https://x.test/login#T' }]] },
    }
    expect(
      loggedFailure(
        new GrammyError(
          'Call to sendMessage failed!',
          { ok: false, error_code: 400, description: 'Bad Request' },
          'sendMessage',
          payload,
        ),
      ),
    ).toEqual({
      method: 'sendMessage',
      error_code: 400,
      description: 'Bad Request',
    })
    const lost = loggedFailure(
      new HttpError("Network request for 'sendMessage' failed!", payload),
    )
    expect(JSON.stringify(lost)).not.toContain('login#')
    expect(lost).toEqual({
      description: "Network request for 'sendMessage' failed!",
    })
  })

  test('in groups: the admin and bound users, when addressed; anyone else is ignored', async () => {
    await start()
    send(STRANGER, groupChat, '/help@MiddenBot', true)
    const theirs = send(VIEWER, groupChat, '/help@MiddenBot', true)
    await untilSent(1)
    const asked = send(OWNER, groupChat, '/help@MiddenBot', true)
    await untilSent(2)
    // Time for any other answer to come.
    send(OWNER, privateChat(OWNER), '/start')
    await untilSent(3)
    const [userHelp, help, started] = sent()
    const intro =
      '提到 Bot 并附上支持的平台链接，或使用 /p，查看预览（不保存）；预览下的「收藏」保存到自己的收藏库。'
    // Help is the asker's alone.
    expect(userHelp).toMatchObject({
      chat_id: String(GROUP),
      text: `${intro}\n/p — 预览链接（不保存）\n/usage — 查看收藏库统计\n/help — 查看使用帮助`,
      reply_parameters: { message_id: theirs },
      ephemeral_message_parameters: { receiver_user_id: VIEWER },
    })
    expect(help).toMatchObject({
      chat_id: String(GROUP),
      text: `${intro}\n/p — 预览链接（不保存）\n/preview — 开关本群的链接预览\n/usage — 查看收藏库统计\n/help — 查看使用帮助`,
      reply_parameters: { message_id: asked },
      ephemeral_message_parameters: { receiver_user_id: OWNER },
    })
    // In private, nothing is.
    expect(started).not.toHaveProperty('ephemeral_message_parameters')
    expect(started!.chat_id).toBe(String(OWNER))
    expect(sent()).toHaveLength(3)
  })

  test('only the stop button acts, for the admin and bound users; old buttons and strangers’ presses do nothing', async () => {
    await start()
    for (const data of ['/list', '/more x', '/refresh x', '/usage'])
      press(OWNER, privateChat(OWNER), data)
    press(STRANGER, privateChat(STRANGER), '/collection_stop x')
    await until('answerCallbackQuery', 5)
    // A stop action on something unknown (or someone else's): the
    // generic answer.
    press(VIEWER, privateChat(VIEWER), '/collection_stop nope')
    await untilSent(1)
    press(OWNER, privateChat(OWNER), '/collection_stop nope')
    await untilSent(2)
    expect(sent()).toEqual([
      expect.objectContaining({
        chat_id: String(VIEWER),
        text: '操作失败，使用 /help 查看用法。',
      }),
      expect.objectContaining({
        chat_id: String(OWNER),
        text: '操作失败，使用 /help 查看用法。',
      }),
    ])
  })

  test('a forwarded channel post is captured, with buttons for its channel', async () => {
    await start({ telegram: true })
    const forward = (from: number, origin: object) => {
      const id = nextId++
      pending.push({
        update_id: id,
        message: {
          message_id: id,
          date: 0,
          chat: privateChat(from),
          from: person(from),
          text: 'High tide at six, see https://example.test/tides',
          forward_origin: origin,
        },
      })
    }
    const channel = {
      type: 'channel',
      date: 0,
      message_id: 42,
      chat: {
        id: -1001500000001,
        type: 'channel',
        title: 'Harbor Notes',
        username: 'harbor_notes',
      },
    }
    forward(OWNER, channel)
    await untilSent(1)
    // The post, not the link in its text.
    expect(
      ctx!.db
        .select({ url: collections.url })
        .from(captures)
        .innerJoin(collections, eq(collections.id, captures.collectionId))
        .all(),
    ).toEqual([{ url: 'https://t.me/harbor_notes/42' }])
    expect(sent()[0]).toMatchObject({
      chat_id: String(OWNER),
      text: '来自频道「Harbor Notes」。',
      buttons: [
        [
          {
            text: '采集整个频道',
            callback_data: '/channel_save 1500000001 harbor_notes',
          },
        ],
      ],
    })
    // Whom else: a bound user captures it as themselves, a stranger is
    // told to bind first, and a forward that hides where it came from is
    // explained.
    forward(VIEWER, channel)
    await untilSent(2)
    forward(STRANGER, channel)
    forward(OWNER, {
      type: 'hidden_user',
      date: 0,
      sender_user_name: 'Someone',
    })
    await untilSent(4)
    expect(
      sent()
        .slice(1)
        .map((m) => [m.chat_id, m.text]),
    ).toEqual([
      [String(VIEWER), '来自频道「Harbor Notes」。'],
      [String(STRANGER), '先在网页的「设置 → 登录方式」中绑定 Telegram。'],
      [String(OWNER), expect.stringContaining('这条转发隐藏了来源')],
    ])
    expect(
      ctx!.db.$client
        .prepare(
          `SELECT u.role FROM submissions s JOIN users u ON u.id = s.user_id
            ORDER BY s.created_at`,
        )
        .all()
        .map((row) => row.role),
    ).toEqual(['admin', 'user'])
    // A private channel's post goes by its id.
    forward(OWNER, {
      ...channel,
      chat: { id: -1001500000002, type: 'channel', title: 'Inner Harbor' },
    })
    await untilSent(5)
    expect(
      ctx!.db.select({ url: collections.url }).from(collections).all(),
    ).toContainEqual({ url: 'https://t.me/c/1500000002/42' })

    // A stranger's press does nothing.
    press(
      STRANGER,
      privateChat(STRANGER),
      '/channel_save 1500000001 harbor_notes',
    )
    await until('answerCallbackQuery', 1)
    expect(sent()).toHaveLength(5)
  })

  const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i
  /** The group's links previewed, as `/preview on` there leaves it. */
  const listGroup = () =>
    ctx!.db
      .insert(telegramPreviewChats)
      .values({ chatId: String(GROUP), title: 'G', addedAt: new Date() })
      .run()
  /** A plain group message with a link in it, addressed to nobody. */
  function post(from: number, url: string) {
    const id = nextId++
    pending.push({
      update_id: id,
      message: {
        message_id: id,
        date: 0,
        chat: groupChat,
        from: person(from),
        text: url,
        entities: [{ type: 'url', offset: 0, length: url.length }],
      },
    })
    return id
  }

  test('a link posted in a group whose links are previewed: progress and errors are the poster’s alone, the preview everyone’s', async () => {
    closeGate()
    await start({ capture: true })
    listGroup()
    const asked = post(VIEWER, 'https://fake.test/p/1')
    // Its progress: to the poster alone, replying to their message.
    await expect.poll(() => sent().length, { timeout: 3000 }).toBe(1)
    const [progress] = sent()
    expect(progress).toMatchObject({
      chat_id: String(GROUP),
      rich: true,
      reply_parameters: { message_id: asked },
      ephemeral_message_parameters: { receiver_user_id: VIEWER },
      text: expect.stringContaining('https://fake.test/p/1'),
    })
    expect(progress!.text).not.toMatch(UUID)
    // It keeps the ephemeral message's own id, to edit and delete it, once
    // Telegram answered.
    await expect
      .poll(() => ctx!.db.select().from(telegramDeliveries).get()?.messageId)
      .toEqual(expect.any(Number))
    const delivery = ctx!.db.select().from(telegramDeliveries).get()!
    expect(delivery).toMatchObject({
      kind: 'preview',
      receiverId: String(VIEWER),
      ephemeral: true,
      messageId: expect.any(Number),
    })
    // Done: the poster's progress goes, the preview is everyone's.
    openGate()
    await expect.poll(() => sent().length, { timeout: 3000 }).toBe(2)
    expect(calls('deleteEphemeralMessage').map((c) => c.body)).toEqual([
      {
        chat_id: String(GROUP),
        receiver_user_id: VIEWER,
        ephemeral_message_id: delivery.messageId,
      },
    ])
    const result = sent()[1]!
    expect(result).toMatchObject({
      chat_id: String(GROUP),
      rich: true,
      reply_parameters: { message_id: asked },
      // The post's text as it is: no id, no quote.
      text: 'Author：\nhello',
    })
    expect(result).not.toHaveProperty('ephemeral_message_parameters')
    expect(result.text).not.toMatch(UUID)
    expect(JSON.stringify(result.rich_message)).not.toContain('blockquote')
    // Its buttons are under it, not in it.
    expect(result.buttons.flat().map((b) => b.text)).toEqual(['原帖', '收藏'])
    expect(JSON.stringify(result.rich_message)).not.toContain('"buttons"')
    // Nothing is saved.
    expect(ctx!.db.select().from(captures).all()).toEqual([])
    // An error is the asker's alone too.
    send(OWNER, groupChat, '/login@MiddenBot', true)
    await untilSent(3)
    expect(sent()[2]).toMatchObject({
      chat_id: String(GROUP),
      text: '请在私聊中使用此命令。',
      ephemeral_message_parameters: { receiver_user_id: OWNER },
    })
  })

  test('a group whose bot Telegram takes no ephemeral messages from (not its admin): the poster’s messages are dropped, never shown to the group; previews still are', async () => {
    closeGate()
    await start({ capture: true })
    listGroup()
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.body.ephemeral_message_parameters
          ? { error_code: 400, description: 'Bad Request: not allowed' }
          : defaultReply(call)
    const shown = () => sent().filter((m) => !m.ephemeral_message_parameters)
    send(VIEWER, groupChat, '/login@MiddenBot', true)
    // Refused as ephemeral, rich and plain: then nothing.
    await expect.poll(() => sent().length).toBe(2)
    const receiver = { receiver_user_id: VIEWER }
    expect(
      sent().map((m) => [m.method, m.ephemeral_message_parameters]),
    ).toEqual([
      ['sendRichMessage', receiver],
      ['sendMessage', receiver],
    ])
    // A preview's progress too; the delivery stops trying.
    const asked = post(VIEWER, 'https://fake.test/p/1')
    await expect
      .poll(
        () => ctx!.db.select().from(telegramDeliveries).get()?.receiverRefused,
        { timeout: 3000 },
      )
      .toBe(true)
    expect(sent()).toHaveLength(4)
    expect(ctx!.db.select().from(telegramDeliveries).get()).toMatchObject({
      receiverId: String(VIEWER),
      messageId: null,
    })
    expect(shown()).toEqual([])
    // The preview is everyone's, as ever: a message of its own.
    openGate()
    await expect.poll(() => shown().length, { timeout: 3000 }).toBe(1)
    expect(shown()[0]).toMatchObject({
      chat_id: String(GROUP),
      reply_parameters: { message_id: asked },
      text: 'Author：\nhello',
    })
    expect(calls('editMessageText')).toEqual([])
    expect(sent()).toHaveLength(5)
  })

  test('an ephemeral command is answered in kind; a press in a group, to the presser alone', async () => {
    await start()
    // `/help` from the group's menu: only the bot sees it, with no id
    // everyone knows and no mention.
    const id = nextId++
    pending.push({
      update_id: id,
      message: {
        message_id: 0,
        ephemeral_message_id: 5,
        date: 0,
        chat: groupChat,
        from: person(VIEWER),
        text: '/help',
        entities: [{ type: 'bot_command', offset: 0, length: 5 }],
      },
    })
    await untilSent(1)
    expect(sent()[0]).toMatchObject({
      chat_id: String(GROUP),
      text: expect.stringContaining('/help — 查看使用帮助'),
      reply_parameters: { ephemeral_message_id: 5 },
      ephemeral_message_parameters: { receiver_user_id: VIEWER },
    })
    // A press on an ephemeral message's button: answered to the presser
    // alone, before the query.
    press(VIEWER, groupChat, '/collection_stop nope')
    await untilSent(2)
    await until('answerCallbackQuery', 1)
    expect(sent()[1]).toMatchObject({
      chat_id: String(GROUP),
      text: '操作失败，使用 /help 查看用法。',
      ephemeral_message_parameters: { callback_query_id: `q${id + 1}` },
    })
    const order = telegram.methods()
    expect(order.lastIndexOf('sendRichMessage')).toBeLessThan(
      order.indexOf('answerCallbackQuery'),
    )
  })

  test('/usage in a group, by a bound user: the site’s totals, for everyone there', async () => {
    await start()
    const asked = send(VIEWER, groupChat, '/usage@MiddenBot', true)
    await untilSent(1)
    expect(sent()[0]).toMatchObject({
      chat_id: String(GROUP),
      reply_parameters: { message_id: asked },
      text: expect.stringMatching(/^动态：0\n账号：\d+\n/),
    })
    expect(sent()[0]).not.toHaveProperty('ephemeral_message_parameters')
  })

  test('binding and unbinding an account sets and clears its commands', async () => {
    await start()
    await until('setMyCommands', 2)
    const other = addUser(ctx!.db, '另一个')
    bindAccount(ctx!.db, other, { id: '10', name: 'O' }, String(OWNER))
    bot!.accountChanged('10')
    await until('setMyCommands', 3)
    expect(scopeOf(calls('setMyCommands')[2]!)).toEqual({
      type: 'chat',
      chat_id: 10,
    })
    // An account bound to nobody: its chat has none.
    bot!.accountChanged('11')
    await until('deleteMyCommands', 4)
    expect(scopeOf(calls('deleteMyCommands')[3]!)).toEqual({
      type: 'chat',
      chat_id: 11,
    })
  })
})

describe('the library in other chats', () => {
  const ID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i

  /** Two posts saved, `hello` by Author; their ids, newest last. */
  async function saved(images = 0, video = false) {
    await start({ capture: true, images, video })
    for (const n of [1, 2])
      submit(ctx!, {
        userId: adminId(ctx!.db),
        url: `https://fake.test/p/${n}`,
      })
    await ctx!.queue.drain()
    return ctx!.db
      .select({ id: library.collectionId })
      .from(library)
      .orderBy(library.createdAt)
      .all()
      .map((row) => row.id)
  }

  function inline(from: number, query: string) {
    const id = nextId++
    pending.push({
      update_id: id,
      inline_query: {
        id: `i${id}`,
        from: person(from),
        query,
        offset: '',
      },
    })
    return `i${id}`
  }

  interface Answer {
    results: {
      id: string
      title: string
      description?: string
      input_message_content: Record<string, unknown>
      reply_markup?: unknown
    }[]
    cache_time?: number
    is_personal?: boolean
    button?: unknown
  }
  async function answer(id: string): Promise<Answer> {
    const find = () =>
      calls('answerInlineQuery').findLast(
        (call) => call.body.inline_query_id === id,
      )
    await expect.poll(find).toBeDefined()
    return find()!.body as unknown as Answer
  }
  /** A result's message as people read it. */
  const shown = (result: Answer['results'][number]) =>
    readMessage({
      ...result.input_message_content,
      ...(result.input_message_content.message_text
        ? { text: result.input_message_content.message_text }
        : {}),
      ...(result.reply_markup ? { reply_markup: result.reply_markup } : {}),
    })

  /** A group message with a link in it, by `from`. */
  function post(from: number, url: string) {
    const id = nextId++
    const text = `看看 ${url}`
    pending.push({
      update_id: id,
      message: {
        message_id: id,
        date: 0,
        chat: groupChat,
        from: person(from),
        text,
        entities: [{ type: 'url', offset: 3, length: url.length }],
      },
    })
    return id
  }

  test('inline mode is turned on at start, with its placeholder', async () => {
    await start()
    expect(calls('setMySettings')[0]!.body).toEqual({
      supports_inline_queries: true,
      inline_query_placeholder: '链接或搜索词',
      inline_feedback_share_denominator: 1,
    })
  })

  test('inline: the newest, a search, a midden link, a platform link; the posts themselves', async () => {
    const [first, second] = await saved()
    // Nothing typed: the newest first, for the asker alone.
    const newest = await answer(inline(VIEWER, ''))
    expect(newest).toMatchObject({ cache_time: 30, is_personal: true })
    expect(newest.results.map((r) => r.id)).toEqual([second, first])
    const [result] = newest.results
    // A post reads as its author and first line.
    expect(result).toMatchObject({ type: 'article', title: 'Author：hello' })
    const message = shown(result!)
    expect(message).toMatchObject({ rich: true, text: 'Author：\nhello' })
    expect(message.text).not.toMatch(ID)
    // No public link: the Mini App.
    expect(message.buttons.flat()).toEqual([
      { text: '原帖', url: 'https://fake.test/p/2' },
      {
        text: '在小程序中打开',
        url: `https://t.me/MiddenBot?startapp=c_${second}`,
      },
    ])

    // The web app's search.
    expect(
      (await answer(inline(VIEWER, 'hello'))).results.map((r) => r.id),
    ).toHaveLength(2)
    expect((await answer(inline(VIEWER, 'nothing-like-it'))).results).toEqual(
      [],
    )
    // Words still being typed are no error: nothing yet.
    expect((await answer(inline(VIEWER, 'from:'))).results).toEqual([])
    // A link to a page of midden, or to the post on its platform.
    for (const link of [
      `${WEB}collection/${first}`,
      `https://t.me/MiddenBot?startapp=c_${first}`,
      'https://fake.test/p/1',
    ])
      expect(
        (await answer(inline(VIEWER, link))).results.map((r) => r.id),
      ).toEqual([first])
    // A link no platform takes: nothing. (One not saved is previewed,
    // link-preview.test.ts.)
    expect(
      (await answer(inline(VIEWER, 'https://elsewhere.test/p/9'))).results,
    ).toEqual([])
    // An article's own link, as the post it is known to be published by.
    ctx!.db
      .insert(xArticlePosts)
      .values({ articleId: '900', postId: '1', addedAt: new Date() })
      .run()
    expect(
      (await answer(inline(VIEWER, 'https://fake.test/a/900'))).results.map(
        (r) => r.id,
      ),
    ).toEqual([first])

    // Shared: its public link, which anyone may open.
    const share = createShare(ctx!.db, { target: 'collection', id: first! })
    const [publicResult] = (
      await answer(inline(VIEWER, `${WEB}s/${share.slug}`))
    ).results
    expect(shown(publicResult!).buttons.flat().at(-1)).toEqual({
      text: '打开公开页面',
      url: `${WEB}s/${share.slug}`,
    })
    // A custom slug in another script: found as pasted, linked escaped.
    setShareSlug(ctx!.db, share.id, '猫猫合集')
    const [named] = (await answer(inline(VIEWER, `${WEB}s/猫猫合集`))).results
    expect(shown(named!).buttons.flat().at(-1)).toEqual({
      text: '打开公开页面',
      url: `${WEB}s/%E7%8C%AB%E7%8C%AB%E5%90%88%E9%9B%86`,
    })
  })

  test('inline: someone unbound is sent to bind; plain results where Telegram refuses rich ones', async () => {
    await saved()
    expect(await answer(inline(STRANGER, 'hello'))).toEqual({
      inline_query_id: expect.any(String),
      results: [],
      cache_time: 0,
      is_personal: true,
      button: { text: '先绑定Telegram', start_parameter: 'bind' },
    })

    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'answerInlineQuery' &&
            JSON.stringify(call.body).includes('rich_message')
          ? { error_code: 400, description: 'Bad Request: refused' }
          : defaultReply(call)
    const id = inline(OWNER, 'hello')
    await expect
      .poll(() =>
        calls('answerInlineQuery').filter((c) => c.body.inline_query_id === id),
      )
      .toHaveLength(2)
    const plain = await answer(id)
    const message = shown(plain.results[0]!)
    expect(message).toMatchObject({ rich: false, text: 'Author：\nhello' })
    expect(message.buttons.flat().map((b) => b.text)).toEqual([
      '原帖',
      '在小程序中打开',
    ])
  })

  /** A result `from` picked, now a message in some chat. */
  function choose(from: number, resultId: string, messageId?: string) {
    const id = nextId++
    pending.push({
      update_id: id,
      chosen_inline_result: {
        result_id: resultId,
        from: person(from),
        query: '',
        ...(messageId ? { inline_message_id: messageId } : {}),
      },
    })
  }

  /** The storage chat set, and Telegram storing albums there. */
  function storing() {
    setStorageChat(ctx!.db, { id: STORE, type: 'channel', title: '存图' })
    let next = 500
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'sendMediaGroup'
          ? {
              result: (JSON.parse(String(call.body.media)) as []).map(() => ({
                message_id: next,
                date: 0,
                chat: { id: Number(STORE), type: 'channel' },
                photo: [{ file_id: `stored-${next++}`, width: 1, height: 1 }],
              })),
            }
          : defaultReply(call)
  }

  /** Waits until the update loop got past everything pushed so far. */
  async function settled() {
    send(OWNER, privateChat(OWNER), '/help')
    const count = sent().length + 1
    await untilSent(count)
  }

  test('inline: answered at once with no upload; a result whose media Telegram lacks goes without them, marked', async () => {
    const [, second] = await saved(2)
    storing()
    const answered = await answer(inline(OWNER, 'https://fake.test/p/2'))
    expect(answered).toMatchObject({ cache_time: 30, is_personal: true })
    expect(calls('sendMediaGroup')).toEqual([])
    expect(calls('sendPhoto')).toEqual([])
    const [result] = answered.results
    expect(result!.id).toBe(`${second}:media`)
    expect(JSON.stringify(result)).not.toContain('"photo"')
    // Its buttons, which make Telegram name the message once sent.
    expect(
      shown(result!)
        .buttons.flat()
        .map((b) => b.text),
    ).toEqual(['原帖', '在小程序中打开'])
  })

  test('inline: a chosen result gets its media: stored silently, then the message edited to the same one with them', async () => {
    const [, second] = await saved(2)
    storing()
    const [result] = (await answer(inline(OWNER, 'https://fake.test/p/2')))
      .results
    choose(OWNER, result!.id, 'inline-1')
    await until('editMessageText', 1)
    const [upload] = calls('sendMediaGroup')
    expect(upload!.body).toMatchObject({
      chat_id: STORE,
      disable_notification: 'true',
    })
    expect(JSON.parse(String(upload!.body.media))).toHaveLength(2)
    const [edit] = calls('editMessageText')
    expect(edit!.body.inline_message_id).toBe('inline-1')
    const before = result!.input_message_content.rich_message as {
      blocks: unknown[]
    }
    const after = edit!.body.rich_message as { blocks: unknown[] }
    // The same message, its pictures first: the files just stored.
    expect(after.blocks.slice(1)).toEqual(before.blocks)
    expect(JSON.stringify(after.blocks[0])).toMatch(
      /"collage".*"stored-\d+".*"stored-\d+"/,
    )
    // Its buttons again, or the edit would drop them.
    expect(edit!.body.reply_markup).toEqual(result!.reply_markup)

    // Telegram has them now: the next answer carries them, nothing to edit.
    const [again] = (await answer(inline(OWNER, 'https://fake.test/p/2')))
      .results
    expect(again!.id).toBe(second)
    expect(JSON.stringify(again)).toContain('stored-')
    choose(OWNER, again!.id, 'inline-2')
    await settled()
    expect(calls('editMessageText')).toHaveLength(1)
    expect(calls('sendMediaGroup')).toHaveLength(1)
  })

  test('inline: no edit without a storage chat, for a plain result, or with no message to edit', async () => {
    const [first] = await saved(1)
    const [result] = (await answer(inline(OWNER, 'https://fake.test/p/1')))
      .results
    expect(result!.id).toBe(`${first}:media`)
    choose(OWNER, result!.id, 'inline-1')
    await settled()

    // Plain, as Telegram refused rich ones: never marked.
    storing()
    const storingReply = telegram.reply
    telegram.reply = (call) =>
      call.method === 'answerInlineQuery' &&
      JSON.stringify(call.body).includes('rich_message')
        ? { error_code: 400, description: 'Bad Request: refused' }
        : storingReply(call)
    const id = inline(OWNER, 'https://fake.test/p/1')
    await expect
      .poll(() =>
        calls('answerInlineQuery').filter((c) => c.body.inline_query_id === id),
      )
      .toHaveLength(2)
    const [plain] = (await answer(id)).results
    expect(plain!.id).toBe(first)
    choose(OWNER, plain!.id, 'inline-2')
    // Telegram named no message.
    choose(OWNER, result!.id)
    await settled()
    expect(calls('sendPhoto')).toEqual([])
    expect(calls('editMessageText')).toEqual([])
  })

  test('inline: an upload or edit that fails is logged, and the message left as it is', async () => {
    const [first] = await saved(1)
    setStorageChat(ctx!.db, { id: STORE, type: 'channel', title: '存图' })
    let upload = false
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'sendPhoto'
          ? upload
            ? {
                result: {
                  message_id: 1,
                  date: 0,
                  chat: { id: Number(STORE), type: 'channel' },
                  photo: [{ file_id: 'stored', width: 1, height: 1 }],
                },
              }
            : { error_code: 500, description: 'Internal Server Error' }
          : call.method === 'editMessageText'
            ? {
                error_code: 400,
                description: 'Bad Request: MESSAGE_ID_INVALID',
              }
            : defaultReply(call)
    const marked = `${first}:media`
    choose(OWNER, marked, 'inline-1')
    await until('sendPhoto', 1)
    await settled()
    expect(calls('editMessageText')).toEqual([])
    expect(logged.join('')).toContain('telegram storage upload failed')

    upload = true
    choose(OWNER, marked, 'inline-2')
    await until('editMessageText', 1)
    await expect
      .poll(() => logged.join(''))
      .toContain('telegram inline result not given its media')
    // The bot goes on.
    await settled()
  })

  test('inline: a saved video on its way is said to be; one that fails, to be on the web', async () => {
    const [first] = await saved(1, true)
    expect(getCollection(ctx!, first!).assets[0]).toMatchObject({
      kind: 'video',
      state: 'ready',
    })
    setStorageChat(ctx!.db, { id: STORE, type: 'channel', title: '存图' })
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'sendVideo'
          ? { error_code: 500, description: 'Internal Server Error' }
          : defaultReply(call)
    const [result] = (await answer(inline(OWNER, 'https://fake.test/p/1')))
      .results
    expect(result!.id).toBe(`${first}:media`)
    expect(shown(result!).paragraphs).toEqual([
      'Author：\nhello\n\n正在获取视频…',
    ])
    choose(OWNER, result!.id, 'inline-1')
    await until('editMessageText', 1)
    expect(readMessage(calls('editMessageText')[0]!.body).paragraphs).toEqual([
      'Author：\nhello\n\n视频未能发送，请在网页查看。',
    ])
  })

  test('inline: an edit refusing a file id learnt earlier stores them all again, and edits once more', async () => {
    const [, second] = await saved(2)
    // One picture known from an earlier message, and no longer good.
    const asset = getCollection(ctx!, second!).assets[0]!
    ctx!.db
      .insert(telegramMedia)
      .values({
        botId: '42',
        hash: asset.sha256!,
        representation: 'photo',
        fileId: 'stale',
      })
      .run()
    storing()
    const storingReply = telegram.reply
    telegram.reply = (call) =>
      call.method === 'sendPhoto'
        ? {
            result: {
              message_id: 1,
              date: 0,
              chat: { id: Number(STORE), type: 'channel' },
              photo: [{ file_id: 'stored-one', width: 1, height: 1 }],
            },
          }
        : call.method === 'editMessageText' &&
            JSON.stringify(call.body).includes('stale')
          ? {
              error_code: 400,
              description:
                'Bad Request: wrong file identifier/HTTP URL specified',
            }
          : storingReply(call)
    choose(OWNER, `${second}:media`, 'inline-1')
    await until('editMessageText', 2)
    // The missing one alone, then both.
    expect(calls('sendPhoto')).toHaveLength(1)
    expect(calls('sendMediaGroup')).toHaveLength(1)
    const last = JSON.stringify(calls('editMessageText')[1]!.body)
    expect(last).not.toContain('stale')
    expect(last).toMatch(/"stored-\d+".*"stored-\d+"/)
  })

  test('inline: a file id Telegram no longer takes is forgotten, and the answer goes without it', async () => {
    const [first] = await saved(1)
    // Known from an earlier message, and no longer good.
    const asset = getCollection(ctx!, first!).assets[0]!
    ctx!.db
      .insert(telegramMedia)
      .values({
        botId: '42',
        hash: asset.sha256!,
        representation: 'photo',
        fileId: 'stale',
      })
      .run()
    telegram.reply = (call) =>
      call.method === 'getUpdates'
        ? { result: pending.splice(0) }
        : call.method === 'answerInlineQuery' &&
            JSON.stringify(call.body).includes('stale')
          ? {
              error_code: 400,
              description:
                'Bad Request: wrong file identifier/HTTP URL specified',
            }
          : defaultReply(call)
    const id = inline(OWNER, `https://fake.test/p/1`)
    await expect
      .poll(() =>
        calls('answerInlineQuery').filter((c) => c.body.inline_query_id === id),
      )
      .toHaveLength(2)
    const answered = await answer(id)
    expect(shown(answered.results[0]!).rich).toBe(true)
    expect(JSON.stringify(answered)).not.toContain('"photo"')
    expect(ctx!.db.select().from(telegramMedia).all()).toEqual([])
  })

  test('chats the admin makes the bot an administrator of are tracked', async () => {
    await start()
    await until('getUpdates', 1)
    expect(calls('getUpdates')[0]!.body.allowed_updates).toEqual(
      expect.arrayContaining(['chosen_inline_result', 'my_chat_member']),
    )
    const id = nextId++
    pending.push({
      update_id: id,
      my_chat_member: {
        chat: { id: Number(STORE), type: 'channel', title: '存图' },
        from: person(OWNER),
        date: 0,
        old_chat_member: { status: 'left', user: person(42) },
        new_chat_member: {
          status: 'administrator',
          user: person(42),
          can_post_messages: true,
        },
      },
    })
    await expect
      .poll(() => trackedChats(ctx!.db, '42'))
      .toEqual([{ id: STORE, type: 'channel', title: '存图', can_post: true }])
  })

  test('a midden link in a group: previewed for everyone when its poster is bound; a note to them alone when it shows nothing', async () => {
    const [first] = await saved()
    // Not addressed to the bot, and still previewed.
    const asked = post(VIEWER, `${WEB}collection/${first}`)
    await untilSent(1)
    expect(sent()[0]).toMatchObject({
      chat_id: String(GROUP),
      rich: true,
      reply_parameters: { message_id: asked },
      text: 'Author：\nhello',
    })
    expect(sent()[0]).not.toHaveProperty('ephemeral_message_parameters')
    // Nothing is captured.
    expect(ctx!.db.select().from(telegramDeliveries).all()).toEqual([])

    // A link that shows nothing: its poster alone is told.
    post(VIEWER, `${WEB}collection/00000000-0000-4000-8000-000000000000`)
    await untilSent(2)
    expect(sent()[1]).toMatchObject({
      text: '这个链接的内容不存在、已不再公开，或你没有权限查看。',
      ephemeral_message_parameters: { receiver_user_id: VIEWER },
    })

    // Someone unbound: nothing at all.
    post(STRANGER, `${WEB}collection/${first}`)
    send(OWNER, groupChat, '/help@MiddenBot', true)
    await untilSent(3)
    expect(sent()[2]!.text).toContain('/help')
  })

  test('in a group whose links are previewed, anyone’s public midden link is previewed; nothing beyond it', async () => {
    const [first] = await saved()
    ctx!.db
      .insert(telegramPreviewChats)
      .values({ chatId: String(GROUP), title: 'G', addedAt: new Date() })
      .run()
    const share = createShare(ctx!.db, { target: 'collection', id: first! })
    const asked = post(STRANGER, `${WEB}s/${share.slug}`)
    await untilSent(1)
    expect(sent()[0]).toMatchObject({
      chat_id: String(GROUP),
      reply_parameters: { message_id: asked },
      text: 'Author：\nhello',
    })
    expect(sent()[0]).not.toHaveProperty('ephemeral_message_parameters')
    // A link into the library itself: not theirs to see.
    post(STRANGER, `${WEB}collection/${first}`)
    await untilSent(2)
    expect(sent()[1]).toMatchObject({
      text: '这个链接的内容不存在、已不再公开，或你没有权限查看。',
      ephemeral_message_parameters: { receiver_user_id: STRANGER },
    })
  })

  test('a midden link in a group with pictures: one rich message, a collage of them, the text and its buttons under it', async () => {
    const [first] = await saved(2)
    const asked = post(VIEWER, `${WEB}collection/${first}`)
    await untilSent(1)
    const [preview] = sent()
    expect(preview).toMatchObject({
      chat_id: String(GROUP),
      rich: true,
      text: 'Author：\nhello',
      // An upload: its fields are JSON text.
      reply_parameters: JSON.stringify({ message_id: asked }),
    })
    const blocks = (
      JSON.parse(String(preview!.rich_message)) as {
        blocks: { type: string }[]
      }
    ).blocks
    expect(blocks.map((b) => b.type)).toEqual(['collage', 'paragraph'])
    expect(JSON.stringify(blocks)).not.toContain('"buttons"')
    expect(preview!.buttons.flat().map((b) => b.text)).toContain('原帖')
    expect(calls('sendMediaGroup')).toEqual([])
  })
})
