// The bot against a fake Telegram: whom it answers, in which chats, with
// which commands and buttons. It captures, helps sign in and notifies;
// viewing and managing the library is the web app's.
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { testContext } from '#testing/context.ts'
import {
  defaultReply,
  FakeTelegram,
  type TelegramCall,
} from '#testing/fake-telegram.ts'
import { addViewer } from '#testing/users.ts'
import { bindAccount } from '#users/telegram.ts'
import { launchBot, type BotHandle } from './launch.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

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

async function start() {
  ctx = testContext()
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

  test('/start login, as the login page’s link sends it, answers with login links', async () => {
    await start()
    send(VIEWER, privateChat(VIEWER), '/start login')
    await until('sendMessage', 1)
    send(STRANGER, privateChat(STRANGER), '/start login')
    await until('sendMessage', 2)
    const [viewer, stranger] = sent()
    expect(viewer).toMatchObject({
      chat_id: String(VIEWER),
      text: '在浏览器中登录，10 分钟内有效，只能用一次。',
    })
    const [[button]] = (
      viewer!.reply_markup as { inline_keyboard: { url: string }[][] }
    ).inline_keyboard as [[{ url: string }]]
    expect(button.url).toMatch(/^https:\/\/midden\.test\/login#[A-Za-z\d]{43}$/)
    // Not bound: where to bind, and no link.
    expect(stranger!.text).toBe(
      '先在网页的「设置 → 登录方式」中绑定 Telegram。',
    )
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
