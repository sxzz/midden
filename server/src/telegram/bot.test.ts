// The bot against a fake Telegram: whom it answers, in which chats, with
// which commands and buttons. It captures, helps sign in and notifies;
// viewing and managing the library is the web app's.
import { eq } from 'drizzle-orm'
import { GrammyError, HttpError } from 'grammy'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { storeAccount, type AccountsContext } from '#accounts/accounts.ts'
import {
  captures,
  collections,
  library,
  loginTokens,
  passkeyTokens,
  watches,
} from '#db/schema.ts'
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
import {
  defaultReply,
  FakeTelegram,
  type TelegramCall,
} from '#testing/fake-telegram.ts'
import { addViewer } from '#testing/users.ts'
import { bindAccount } from '#users/telegram.ts'
import { loggedFailure } from './bot.ts'
import { launchBot, type BotHandle } from './launch.ts'
import { loginStartParam } from './login-start.ts'

const OWNER = 7
const VIEWER = 8
const STRANGER = 9
const GROUP = -100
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
  await bot?.stop()
  bot = undefined
  await ctx?.queue.stop()
  ctx = undefined
  await telegram.stop()
})

/** What the bot logged, one JSON line each. */
let logged: string[] = []

async function start(options: { telegram?: boolean } = {}) {
  logged = []
  ctx = testContext({
    logger: pino({ level: 'debug' }, { write: (line) => logged.push(line) }),
    // Telegram channels to capture, read through a made-up account.
    ...(options.telegram
      ? {
          platforms: [createTelegramPlatform({ connector: new FakeMtproto() })],
        }
      : {}),
  })
  if (options.telegram)
    storeAccount(
      ctx,
      'telegram',
      TELEGRAM_PROVIDER,
      encodeCredential(CREDENTIAL),
      { accountId: SELF.id, username: SELF.username },
    )
  const viewer = addViewer(ctx.db, '朋友')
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
const sent = () => calls('sendMessage').map((call) => call.body)

/** Waits until Telegram has had `count` calls of `method`. */
async function until(method: string, count: number) {
  await expect.poll(() => calls(method).length).toBeGreaterThanOrEqual(count)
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
    // A bound viewer's chat, once the bot runs.
    await until('setMyCommands', 2)
    const viewer = calls('setMyCommands')[1]!
    expect(scopeOf(viewer)).toEqual({ type: 'chat', chat_id: VIEWER })
    expect(names(viewer)).toEqual(['start', 'passkey', 'login', 'help'])
    // The admin in a group, once they write there.
    send(OWNER, groupChat, '/help@MiddenBot', true)
    await until('setMyCommands', 3)
    const member = calls('setMyCommands')[2]!
    expect(scopeOf(member)).toEqual({
      type: 'chat_member',
      chat_id: GROUP,
      user_id: OWNER,
    })
    expect(names(member)).toEqual(['save', 'help'])
  })

  test('in private: the admin, a bound viewer, anyone else once per message', async () => {
    await start()
    send(OWNER, privateChat(OWNER), '/help')
    await until('sendMessage', 1)
    send(VIEWER, privateChat(VIEWER), '/help')
    await until('sendMessage', 2)
    send(VIEWER, privateChat(VIEWER), 'https://x.com/a/status/1')
    await until('sendMessage', 3)
    send(STRANGER, privateChat(STRANGER), '/start')
    send(STRANGER, privateChat(STRANGER), 'https://x.com/a/status/1')
    await until('sendMessage', 5)
    const [owner, viewer, save, ...stranger] = sent()
    expect(owner!.text).toContain('/usage — 查看收藏库统计')
    expect(owner!.reply_markup).toEqual({
      inline_keyboard: [
        [{ text: '打开', url: 'https://t.me/MiddenBot?startapp' }],
      ],
    })
    expect(viewer!.text).toBe(
      '/start — 开始使用\n/passkey — 添加网页登录的通行密钥\n/login — 在浏览器中登录\n/help — 查看使用帮助',
    )
    expect(save!.text).toBe('只有管理员可以保存。')
    expect(stranger).toHaveLength(2)
    for (const reply of stranger) {
      expect(reply).toMatchObject({
        chat_id: String(STRANGER),
        text: '先在网页的「设置 → 登录方式」中绑定 Telegram。',
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '打开设置',
                url: 'https://midden.test/settings/login',
              },
            ],
          ],
        },
      })
    }
  })

  test('/start login_<id>, as the login page’s link sends it, answers with that domain’s login link', async () => {
    await start()
    const param = loginStartParam('https://midden.test')
    send(VIEWER, privateChat(VIEWER), `/start ${param}`)
    await until('sendMessage', 1)
    send(STRANGER, privateChat(STRANGER), `/start ${param}`)
    await until('sendMessage', 2)
    send(VIEWER, privateChat(VIEWER), '/start login_unknown')
    await until('sendMessage', 3)
    const [viewer, stranger, unknown] = sent()
    expect(viewer).toMatchObject({
      chat_id: String(VIEWER),
      text: '登录 midden.test，10 分钟内有效，只能用一次。',
    })
    const { inline_keyboard: keyboard } = viewer!.reply_markup as {
      inline_keyboard: { text: string; url: string }[][]
    }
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
          : call.method === 'sendMessage'
            ? (reply as never)
            : defaultReply(call)
    }
    const tokensSent = () =>
      sent().flatMap((body) =>
        (
          (body.reply_markup as { inline_keyboard: { url: string }[][] })
            ?.inline_keyboard ?? []
        )
          .flat()
          .map((button) => button.url.split('#', 2)[1]!),
      )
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
      ['sendMessage', 400],
      ['sendMessage', 429],
    ])
    const everything = logged.join('\n')
    for (const token of tokens) expect(everything).not.toContain(token)
    expect(everything).not.toMatch(/\/(login|passkey)#/)
    expect(everything).not.toContain('reply_markup')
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

  test('in groups: the admin alone, when addressed; everyone else is ignored', async () => {
    await start()
    send(VIEWER, groupChat, '/help@MiddenBot', true)
    send(STRANGER, groupChat, '/help@MiddenBot', true)
    const asked = send(OWNER, groupChat, '/help@MiddenBot', true)
    await until('sendMessage', 1)
    // Time for any other answer to come.
    send(OWNER, privateChat(OWNER), '/start')
    await until('sendMessage', 2)
    const [help, started] = sent()
    expect(help).toMatchObject({
      chat_id: String(GROUP),
      text: '发送支持的平台链接保存内容（每次最多 200 个）。\n/save — 保存帖子\n/help — 查看使用帮助',
      reply_parameters: { message_id: asked },
    })
    expect(started!.chat_id).toBe(String(OWNER))
    expect(sent()).toHaveLength(2)
  })

  test('only the stop button acts; old buttons and others’ presses do nothing', async () => {
    await start()
    for (const data of ['/list', '/more x', '/refresh x', '/usage'])
      press(OWNER, privateChat(OWNER), data)
    press(VIEWER, privateChat(VIEWER), '/collection_stop x')
    press(STRANGER, privateChat(STRANGER), '/collection_stop x')
    await until('answerCallbackQuery', 6)
    // The admin's stop action on something unknown: the generic answer.
    press(OWNER, privateChat(OWNER), '/collection_stop nope')
    await until('sendMessage', 1)
    expect(sent()).toEqual([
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
    await until('sendMessage', 1)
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
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '采集整个频道',
              callback_data: '/channel_save 1500000001 harbor_notes',
            },
            {
              text: '每天更新这个频道',
              callback_data: '/channel_watch 1500000001 harbor_notes',
            },
          ],
        ],
      },
    })
    // Whom else: a viewer may not save, a stranger is told to bind first,
    // and a forward that hides where it came from is explained.
    forward(VIEWER, channel)
    forward(STRANGER, channel)
    forward(OWNER, {
      type: 'hidden_user',
      date: 0,
      sender_user_name: 'Someone',
    })
    await until('sendMessage', 4)
    expect(
      sent()
        .slice(1)
        .map((m) => m.text),
    ).toEqual([
      '只有管理员可以保存。',
      '先在网页的「设置 → 登录方式」中绑定 Telegram。',
      expect.stringContaining('这条转发隐藏了来源'),
    ])
    // A private channel's post goes by its id.
    forward(OWNER, {
      ...channel,
      chat: { id: -1001500000002, type: 'channel', title: 'Inner Harbor' },
    })
    await until('sendMessage', 5)
    expect(
      ctx!.db.select({ url: collections.url }).from(collections).all(),
    ).toContainEqual({ url: 'https://t.me/c/1500000002/42' })

    // Every day: not saved yet, so the channel is captured first.
    press(OWNER, privateChat(OWNER), '/channel_watch 1500000001 harbor_notes')
    await until('sendMessage', 6)
    expect(sent()[5]!.text).toBe(
      '频道还没有保存：已开始采集，完成后再点「每天更新这个频道」。',
    )
    const profile = ctx!.db
      .select()
      .from(collections)
      .where(eq(collections.url, 'https://t.me/harbor_notes'))
      .get()!
    expect(profile.kind).toBe('profile')
    // Once saved (as its capture would leave it), the button sets the watch.
    ctx!.db
      .update(collections)
      .set({ externalId: '1500000001' })
      .where(eq(collections.id, profile.id))
      .run()
    ctx!.db
      .insert(library)
      .values({
        collectionId: profile.id,
        providerId: TELEGRAM_PROVIDER,
        adapterId: 'telegram',
      })
      .onConflictDoNothing()
      .run()
    press(OWNER, privateChat(OWNER), '/channel_watch 1500000001 harbor_notes')
    await until('sendMessage', 7)
    expect(sent()[6]!.text).toBe('已设为每天更新这个频道，可在网页中修改。')
    expect(ctx!.db.select().from(watches).all()).toMatchObject([
      {
        collectionId: profile.id,
        everyCount: 1,
        everyUnit: 'day',
        options: { posts: 'until_existing' },
      },
    ])
    // Nobody but the admin presses it.
    press(VIEWER, privateChat(VIEWER), '/channel_save 1500000001 harbor_notes')
    await until('answerCallbackQuery', 3)
    expect(sent()).toHaveLength(7)
  })

  test('binding and unbinding an account sets and clears its commands', async () => {
    await start()
    await until('setMyCommands', 2)
    const other = addViewer(ctx!.db, '另一个')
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
