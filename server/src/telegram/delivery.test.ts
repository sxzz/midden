import { Buffer } from 'node:buffer'
import { GrammyError, type Api } from 'grammy'
import { afterEach, describe, expect, test } from 'vitest'
import { captureHandlers } from '#capture/handlers.ts'
import { submit } from '#capture/submit.ts'
import { loginTokens, passkeyTokens, telegramDeliveries } from '#db/schema.ts'
import { addOrigin } from '#http/origins.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import { FakeFailure, fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { readMessage } from '#testing/fake-telegram.ts'
import { addUser } from '#testing/users.ts'
import { adminId } from '#users/users.ts'
import { handle, type Request, type Sender } from './commands.ts'
import { DeliveryWorker, enqueueDelivery } from './delivery.ts'
import { loginStartParam } from './login-start.ts'
import { Media } from './media.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2])
const WEB = 'https://midden.test/'
let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/**
 * The blocks Telegram would answer a rich message with: its photos with
 * file ids of their own.
 */
function richBlocks(rich: unknown): unknown[] {
  const photo = (b: { type: string; blocks?: unknown[] }): unknown =>
    b.type === 'photo'
      ? {
          type: 'photo',
          photo: [{ file_id: 'rich-photo', width: 1, height: 1 }],
        }
      : b.type === 'collage'
        ? { ...b, blocks: (b.blocks as (typeof b)[]).map(photo) }
        : b
  return (rich as { blocks: { type: string }[] }).blocks.map(photo)
}

/** Telegram refusing a request, as it does a rich message it won't take. */
const refusal = (method: string) =>
  new GrammyError(
    `Call to ${method} failed!`,
    { ok: false, error_code: 400, description: 'Bad Request: refused' },
    method,
    {},
  )

/** A Telegram API that records calls and hands out message ids. */
function fakeApi(refuseRich = new Set<string>(), refuseEphemeral = false) {
  const calls: { method: string; args: unknown[] }[] = []
  let next = 100
  const record =
    (
      method: string,
      result: (args: unknown[]) => unknown = () => ({ message_id: next++ }),
    ) =>
    async (...args: unknown[]) => {
      calls.push({ method, args })
      return result(args)
    }
  // An ephemeral message has no id everyone knows, but its own; a bot
  // that is not the group's admin may not send one.
  const sentId = (args: unknown[]) => {
    const ephemeral = (
      args[2] as { ephemeral_message_parameters?: unknown } | undefined
    )?.ephemeral_message_parameters
    if (ephemeral && refuseEphemeral) throw refusal('sendMessage')
    return ephemeral
      ? { message_id: 0, ephemeral_message_id: next++ }
      : { message_id: next++ }
  }
  const api = {
    sendMessage: record('sendMessage', sentId),
    sendRichMessage: record('sendRichMessage', (args) => {
      if (refuseRich.size && refuseRich.has('sendRichMessage'))
        throw refusal('sendRichMessage')
      return {
        ...sentId(args),
        rich_message: { blocks: richBlocks(args[1]) },
      }
    }),
    // A rich edit answers with the message, as Telegram does: its media
    // with their file ids.
    editMessageText: record('editMessageText', (args) => {
      const rich = args[2]
      if (typeof rich !== 'object') return true
      const media = (rich as { blocks: { type: string }[] }).blocks.some(
        (b) => b.type === 'photo' || b.type === 'collage',
      )
      if (refuseRich.has('editMessageText') && media)
        throw refusal('editMessageText')
      return { message_id: args[1], rich_message: { blocks: richBlocks(rich) } }
    }),
    editEphemeralMessageText: record('editEphemeralMessageText', () => true),
    deleteEphemeralMessage: record('deleteEphemeralMessage', () => true),
    deleteMessage: record('deleteMessage', () => true),
    editMessageReplyMarkup: record('editMessageReplyMarkup', () => true),
    sendPhoto: record('sendPhoto', () => ({
      message_id: next++,
      photo: [{ file_id: 'photo-id', width: 1, height: 1 }],
    })),
    sendMediaGroup: record('sendMediaGroup', (args) =>
      (args[1] as unknown[]).map(() => ({ message_id: next++ })),
    ),
  }
  return { api: api as unknown as Api, calls }
}

function setup(
  images: number,
  options: {
    fail?: boolean
    refuseRich?: boolean
    refuseEphemeral?: boolean
    /** Telegram will not edit a text message into one with media. */
    refuseMediaEdit?: boolean
  } = {},
) {
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: (req) => {
          if (options.fail)
            throw new FakeFailure(status.PERMISSION_DENIED, 'no access')
          return {
            text: 'hello',
            authorName: 'Author',
            resources: Array.from({ length: images }, (_, i) => ({
              url: `https://m.test/${i}.jpg`,
              kind: 'image',
              immutableKey: '',
              altText: '',
              sensitive: false,
              purpose: '',
            })),
            graph: postGraph(req.externalId, {}, undefined, {
              resourceIndices: Array.from({ length: images }, (_, i) => i),
            }),
          }
        },
      }),
    ],
    handlers: captureHandlers,
    fetch: async (input) =>
      new Response(Buffer.concat([JPEG, Buffer.from(String(input))])),
  })
  ctx.queue.start()
  const { api, calls } = fakeApi(
    new Set([
      ...(options.refuseRich ? ['sendRichMessage'] : []),
      ...(options.refuseMediaEdit ? ['editMessageText'] : []),
    ]),
    options.refuseEphemeral,
  )
  const worker = new DeliveryWorker({
    ctx,
    api,
    media: new Media({
      api,
      db: ctx.db,
      blobs: ctx.blobs,
      botId: '1',
    }),
    miniApp: 'MiddenBot',
  })
  const admin: Sender = { role: 'admin', userId: adminId(ctx.db) }
  return { ctx, worker, calls, admin }
}

const request = (sender: Sender | undefined, patch: Partial<Request>) =>
  ({
    command: 'save',
    arg: '',
    group: false,
    chatId: '42',
    messageId: 1,
    updateId: 7,
    links: [],
    sender,
    ...patch,
  }) satisfies Request

/** Where a method takes the message's content, text or rich. */
const CONTENT: Record<string, number> = {
  sendMessage: 1,
  sendRichMessage: 1,
  editMessageText: 2,
  editEphemeralMessageText: 3,
}

/** A call as people read it: its text, rich or plain, and buttons. */
function read(call: {
  method: string
  args: unknown[]
}): Record<string, unknown> & ReturnType<typeof readMessage> {
  const at = CONTENT[call.method]
  const content = at === undefined ? undefined : call.args[at]
  const other = (call.args.at(-1) ?? {}) as Record<string, unknown>
  return {
    ...other,
    ...readMessage({
      ...other,
      ...(typeof content === 'string'
        ? { text: content }
        : content
          ? { rich_message: content }
          : {}),
    }),
  }
}

/** The buttons of a call: their labels, and where they go. */
const buttons = (call: { method: string; args: unknown[] }) =>
  read(call).buttons.flat()

const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i

describe('telegram delivery', () => {
  test('a text post: status message, then edited into the result', async () => {
    const { ctx, worker, calls, admin } = setup(0)
    const reply = handle(
      { ctx, version: 'dev' },
      request(admin, { links: ['https://fake.test/p/1'] }),
    )
    expect(reply).toEqual({})
    // The queue claims the capture job once the submitting task yields.
    await Promise.resolve()
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual(['sendRichMessage'])
    expect(read(calls[0]!).text).toBe('正在采集…\nhttps://fake.test/p/1')
    const submission = ctx.db.select().from(telegramDeliveries).get()!.ref
    // Its progress is in the Mini App, and nothing else to press; the
    // button is in the message.
    expect(buttons(calls[0]!)).toEqual([
      {
        text: '在小程序查看进度',
        url: `https://t.me/MiddenBot?startapp=r_${submission}`,
      },
    ])
    expect(read(calls[0]!).reply_markup).toBeUndefined()
    await ctx.queue.drain()
    ctx.db
      .update(telegramDeliveries)
      .set({ nextAt: new Date(0) })
      .run()
    await worker.runDue()
    const edit = calls.at(-1)!
    expect(edit.method).toBe('editMessageText')
    // The post as it is: no id, no quote; the buttons in it, none under.
    expect(read(edit).text).toBe('Author：\nhello')
    expect(JSON.stringify(edit.args[2])).not.toContain('blockquote')
    expect(read(edit).reply_markup).toEqual({ inline_keyboard: [] })
    expect(buttons(edit).map((b) => b.text)).toEqual(['原帖', '在小程序中打开'])
    for (const call of calls) expect(read(call).text).not.toMatch(UUID)
    expect(ctx.db.select().from(telegramDeliveries).get()?.state).toBe('done')
  })

  test('a failed capture links to its details alone', async () => {
    const { ctx, worker, calls } = setup(0, { fail: true })
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    await ctx.queue.drain()
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
    await worker.runDue()
    expect(read(calls.at(-1)!).text).toMatch(/^收藏失败\n/)
    expect(buttons(calls.at(-1)!)).toEqual([
      {
        text: '在小程序查看详情',
        url: `https://t.me/MiddenBot?startapp=r_${job.submissionId}`,
      },
    ])
  })

  test('in a group, progress and errors go to the asker alone', async () => {
    const { ctx, worker, calls } = setup(0, { fail: true })
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    enqueueDelivery(ctx, {
      ref: job.submissionId,
      chatId: '-100',
      group: true,
      replyTo: 3,
      receiverId: '8',
    })
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual(['sendRichMessage'])
    expect(read(calls[0]!)).toMatchObject({
      reply_parameters: { message_id: 3 },
      ephemeral_message_parameters: { receiver_user_id: 8 },
    })
    const delivery = ctx.db.select().from(telegramDeliveries).get()!
    expect(delivery).toMatchObject({ ephemeral: true, receiverId: '8' })
    // Failed: the asker's message says so, edited as theirs.
    await ctx.queue.drain()
    ctx.db
      .update(telegramDeliveries)
      .set({ nextAt: new Date(0) })
      .run()
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual([
      'sendRichMessage',
      'editEphemeralMessageText',
    ])
    expect(calls[1]!.args.slice(0, 3)).toEqual(['-100', 8, delivery.messageId])
    expect(read(calls[1]!).text).toMatch(/^收藏失败\n/)
  })

  test('in a group whose bot may not send ephemeral messages, the asker’s progress and errors are dropped, never shown to all', async () => {
    const { ctx, worker, calls } = setup(0, {
      fail: true,
      refuseEphemeral: true,
    })
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    enqueueDelivery(ctx, {
      ref: job.submissionId,
      chatId: '-100',
      group: true,
      replyTo: 3,
      receiverId: '8',
    })
    await worker.runDue()
    // Tried for the asker alone, rich and plain; nothing for the group.
    expect(
      calls.map((c) => [c.method, read(c).ephemeral_message_parameters]),
    ).toEqual([
      ['sendRichMessage', { receiver_user_id: 8 }],
      ['sendMessage', { receiver_user_id: 8 }],
    ])
    expect(ctx.db.select().from(telegramDeliveries).get()).toMatchObject({
      receiverRefused: true,
      messageId: null,
    })
    // Failed: an error is the asker's too, so nobody is told; and no more
    // tries.
    await ctx.queue.drain()
    ctx.db
      .update(telegramDeliveries)
      .set({ nextAt: new Date(0) })
      .run()
    await worker.runDue()
    expect(calls).toHaveLength(2)
    expect(ctx.db.select().from(telegramDeliveries).get()!.state).toBe('done')
  })

  test('one photo: one rich message with it, the text and the buttons', async () => {
    const { ctx, worker, calls } = setup(1)
    submit(ctx, { userId: adminId(ctx.db), url: 'https://fake.test/p/1' })
    await ctx.queue.drain()
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual(['sendRichMessage'])
    const rich = calls[0]!.args[1] as { blocks: { type: string }[] }
    expect(rich.blocks.map((b) => b.type)).toEqual([
      'photo',
      'paragraph',
      'buttons',
      'buttons',
    ])
    expect(read(calls[0]!).text).toBe('Author：\nhello')
    // Its file id is kept, for the next time.
    expect(
      ctx.db.$client.prepare('SELECT file_id FROM telegram_media').all(),
    ).toEqual([{ file_id: 'rich-photo' }])
  })

  test('a photo post: the status message the chat saw is edited into the result, photo and all', async () => {
    const { ctx, worker, calls, admin } = setup(1)
    handle(
      { ctx, version: 'dev' },
      request(admin, { links: ['https://fake.test/p/1'] }),
    )
    await Promise.resolve()
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual(['sendRichMessage'])
    const status = ctx.db.select().from(telegramDeliveries).get()!.messageId
    await ctx.queue.drain()
    ctx.db
      .update(telegramDeliveries)
      .set({ nextAt: new Date(0) })
      .run()
    await worker.runDue()
    // Nothing deleted, nothing new: the same message, now the post.
    expect(calls.map((c) => c.method)).toEqual([
      'sendRichMessage',
      'editMessageText',
    ])
    const edit = calls[1]!
    expect(edit.args[1]).toBe(status)
    expect(
      (edit.args[2] as { blocks: { type: string }[] }).blocks.map(
        (b) => b.type,
      ),
    ).toEqual(['photo', 'paragraph', 'buttons', 'buttons'])
    expect(read(edit).text).toBe('Author：\nhello')
    // The photo's file id, from the edited message, for the next time.
    expect(
      ctx.db.$client.prepare('SELECT file_id FROM telegram_media').all(),
    ).toEqual([{ file_id: 'rich-photo' }])
    expect(ctx.db.select().from(telegramDeliveries).get()).toMatchObject({
      state: 'done',
      messageId: status,
    })
  })

  test('a status message Telegram will not edit into media goes, and the result is sent anew', async () => {
    const { ctx, worker, calls, admin } = setup(1, { refuseMediaEdit: true })
    handle(
      { ctx, version: 'dev' },
      request(admin, { links: ['https://fake.test/p/1'] }),
    )
    await Promise.resolve()
    await worker.runDue()
    await ctx.queue.drain()
    ctx.db
      .update(telegramDeliveries)
      .set({ nextAt: new Date(0) })
      .run()
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual([
      'sendRichMessage',
      'editMessageText',
      'deleteMessage',
      'sendRichMessage',
    ])
    expect(read(calls[3]!).text).toBe('Author：\nhello')
    expect(ctx.db.select().from(telegramDeliveries).get()?.state).toBe('done')
  })

  test('a rich message Telegram refuses: one photo with its caption, then the buttons under it', async () => {
    const { ctx, worker, calls } = setup(1, { refuseRich: true })
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    await ctx.queue.drain()
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual([
      'sendRichMessage',
      'sendPhoto',
      'editMessageReplyMarkup',
    ])
    expect((calls[1]!.args[2] as { caption: string }).caption).toBe(
      'Author：\nhello',
    )
    expect(buttons(calls[2]!).map((b) => b.text)).toEqual([
      '原帖',
      '在小程序中打开',
    ])
  })

  test('an album is a collage in the rich message; refused, it goes first and the text follows with the buttons', async () => {
    const { ctx, worker, calls } = setup(3)
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    await ctx.queue.drain()
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
    await worker.runDue()
    expect(calls.map((c) => c.method)).toEqual(['sendRichMessage'])
    const [collage] = (
      calls[0]!.args[1] as { blocks: { type: string; blocks?: unknown[] }[] }
    ).blocks
    expect(collage).toMatchObject({ type: 'collage' })
    expect(collage!.blocks).toHaveLength(3)

    const refused = setup(3, { refuseRich: true })
    const again = submit(refused.ctx, {
      userId: adminId(refused.ctx.db),
      url: 'https://fake.test/p/1',
    })
    await refused.ctx.queue.drain()
    enqueueDelivery(refused.ctx, { ref: again.submissionId, chatId: '42' })
    await refused.worker.runDue()
    // Plain from there on: no second rich try for the text.
    expect(refused.calls.map((c) => c.method)).toEqual([
      'sendRichMessage',
      'sendMediaGroup',
      'sendMessage',
    ])
    expect(refused.calls[2]!.args[2]).toMatchObject({
      reply_markup: { inline_keyboard: expect.any(Array) },
    })
  })
})

describe('telegram commands', () => {
  const START_REVISION = '0123456789abcdef0123456789abcdef01234567'

  test('/start and /help list what the sender may use, with the Open button alone', () => {
    const { ctx, admin } = setup(0)
    const viewer: Sender = { role: 'user', userId: addUser(ctx.db) }
    const c = { ctx, version: 'abc', miniApp: 'MiddenBot' }
    const open = [
      [{ text: '打开小程序', url: 'https://t.me/MiddenBot?startapp' }],
    ]
    const start = handle(c, request(admin, { command: 'start' }))
    expect(start).toEqual({
      text: [
        '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。',
        '/start — 开始使用',
        '/save — 保存动态',
        '/usage — 查看收藏库统计',
        '/passkey — 添加网页登录的通行密钥',
        '/login — 在浏览器中登录',
        '/help — 查看使用帮助',
        '',
        '版本：abc',
      ].join('\n'),
      entities: [{ type: 'code', offset: start.text!.length - 3, length: 3 }],
      keyboard: open,
    })
    expect(handle(c, request(viewer, { command: 'help' }))).toEqual({
      text: '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。\n/start — 开始使用\n/save — 保存动态\n/usage — 查看收藏库统计\n/passkey — 添加网页登录的通行密钥\n/login — 在浏览器中登录\n/help — 查看使用帮助',
      entities: [],
      keyboard: open,
    })
    // In a group, the admin's: what works there.
    expect(
      handle(c, request(admin, { command: 'help', group: true })).text,
    ).toBe(
      '发送支持的平台链接保存内容（每次最多 200 个）。\n/save — 保存动态\n/usage — 查看收藏库统计\n/help — 查看使用帮助',
    )
    // Without the Mini App, no button.
    expect(
      handle({ ctx, version: 'abc' }, request(admin, { command: 'help' }))
        .keyboard,
    ).toEqual([])
    for (const [version, label] of [
      [START_REVISION, '0123456'],
      [`${START_REVISION}-dirty`, '0123456-dirty'],
    ]) {
      const reply = handle(
        { ctx, version },
        request(admin, { command: 'start' }),
      )
      expect(reply.text).toContain(`\n\n版本：${label}`)
      expect(reply.entities).toEqual([
        {
          type: 'text_link',
          offset: reply.text!.length - label.length,
          length: label.length,
          url: `https://github.com/sxzz/midden/commit/${START_REVISION}`,
        },
      ])
    }
  })

  test('/usage: the library’s totals, nothing by time; the same for every bound user, in private and in groups', async () => {
    const { ctx, admin } = setup(0)
    const c = { ctx, version: 'dev' }
    submit(ctx, { userId: adminId(ctx.db), url: 'https://fake.test/p/1' })
    await ctx.queue.drain()
    const usage = handle(c, request(admin, { command: 'usage' }))
    expect(usage.text).toMatch(
      /^动态：1\n账号：\d+\n含图片的动态：0\n含视频的动态：0\n已用空间：\d+\.\d MiB$/,
    )
    // Site-wide and read-only: a user sees the same, in a group too, where
    // everyone does (a result, not the asker's alone).
    const viewer: Sender = { role: 'user', userId: addUser(ctx.db) }
    for (const group of [false, true])
      expect(handle(c, request(viewer, { command: 'usage', group }))).toEqual({
        ...usage,
        public: true,
      })
    expect(usage.public).toBe(true)
  })

  test('the commands that viewed or managed the library are gone', () => {
    const { ctx, admin } = setup(0)
    const c = { ctx, version: 'dev' }
    for (const command of [
      'list',
      'show',
      'status',
      'retry',
      'refresh',
      'delete',
      'account',
      'account_delete',
      'account_add',
      'more',
      'more1000',
      'page_retry',
    ])
      expect(handle(c, request(admin, { command })).text).toBe(
        '操作失败，使用 /help 查看用法。',
      )
  })

  test('a bound user saves as themselves, replied to in their own chat; their stop button stops theirs alone', async () => {
    const { ctx, worker, calls, admin } = setup(0)
    const c = { ctx, version: 'dev' }
    const user: Sender = { role: 'user', userId: addUser(ctx.db) }
    expect(
      handle(c, {
        ...request(user, { links: ['https://fake.test/p/1'] }),
        chatId: '77',
      }),
    ).toEqual({})
    const delivery = ctx.db.select().from(telegramDeliveries).get()!
    expect(delivery.chatId).toBe('77')
    expect(
      ctx.db.$client
        .prepare('SELECT user_id FROM submissions WHERE id = ?')
        .get(delivery.ref),
    ).toEqual({ user_id: user.userId })
    await Promise.resolve()
    await worker.runDue()
    expect(calls.map((call) => call.args[0])).toEqual(['77'])
    // Another's record is none to stop; their own is theirs.
    const stop = (who: Sender) =>
      handle(c, request(who, { command: 'collection_stop', arg: delivery.ref }))
        .text
    expect(stop(admin)).toBe('操作失败，使用 /help 查看用法。')
    await ctx.queue.drain()
    expect(
      handle(
        c,
        request(admin, {
          links: Array.from(
            { length: 201 },
            (_, i) => `https://fake.test/p/${i}`,
          ),
        }),
      ).text,
    ).toBe('每次最多 200 个链接。')
    expect(handle(c, request(admin, {})).text).toBe(
      '请发送支持的链接，或使用 /help。',
    )
  })

  test('/passkey makes links for whoever sent it', () => {
    const { ctx, admin } = setup(0)
    const viewer: Sender = { role: 'user', userId: addUser(ctx.db) }
    const c = { ctx, version: 'dev', webAppUrl: WEB }
    addOrigin(ctx.db, WEB, 'https://other.test')
    const mine = handle(c, request(viewer, { command: 'passkey' }))
    // Another domain makes no second link, nor a choice.
    expect(mine.text).toBe('为 midden.test 添加通行密钥，10 分钟内有效。')
    expect(mine.keyboard!.flat().map((b) => b.text)).toEqual(['在浏览器中添加'])
    handle(c, request(admin, { command: 'passkey' }))
    const owners = ctx.db
      .select({ user: passkeyTokens.userId })
      .from(passkeyTokens)
      .all()
      .map((row) => row.user)
      .toSorted()
    // The admin's links did not end the viewer's.
    expect(owners).toEqual([admin.userId, viewer.userId].toSorted())
  })

  const buttonsOf = (reply: { keyboard?: unknown[][] }) =>
    reply.keyboard!.flat() as { text: string; url: string }[]

  test('/login makes one one-time link, on the primary domain, for whoever sent it, in private only', () => {
    const { ctx, admin } = setup(0)
    const viewer: Sender = { role: 'user', userId: addUser(ctx.db) }
    const c = { ctx, version: 'dev', webAppUrl: WEB }
    // Another domain makes no second link, nor a choice.
    addOrigin(ctx.db, WEB, 'https://other.test')
    const mine = handle(c, request(viewer, { command: 'login' }))
    expect(mine.text).toBe('登录 midden.test，10 分钟内有效，只能用一次。')
    const buttons = buttonsOf(mine)
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.text).toBe('在浏览器中登录')
    expect(buttons[0]!.url).toMatch(
      /^https:\/\/midden\.test\/login#[A-Za-z\d]{43}$/,
    )
    // Only the digest is kept, under the sender.
    const kept = ctx.db.select().from(loginTokens).all()
    expect(kept.map((row) => [row.userId, row.origin])).toEqual([
      [viewer.userId, 'https://midden.test'],
    ])
    expect(JSON.stringify(kept)).not.toContain(buttons[0]!.url.split('#', 2)[1])
    // The admin's link did not end the viewer's; asking again ends one's own.
    handle(c, request(admin, { command: 'login' }))
    handle(c, request(viewer, { command: 'login' }))
    const after = ctx.db.select().from(loginTokens).all()
    expect(after).toHaveLength(2)
    expect(after.map((row) => row.digest)).not.toContain(kept[0]!.digest)
    // Not in a group, where the link would show to everyone.
    expect(
      handle(c, request(admin, { command: 'login', group: true })).text,
    ).toBe('请在私聊中使用此命令。')
    // Nobody else gets one.
    expect(handle(c, request(undefined, { command: 'login' })).text).toBe(
      '先在网页的「设置 → 登录方式」中绑定 Telegram。',
    )
    expect(ctx.db.select().from(loginTokens).all()).toHaveLength(2)
  })

  test('link commands make links for https domains only, and take them back unsent', () => {
    const { ctx, admin } = setup(0)
    const viewer: Sender = { role: 'user', userId: addUser(ctx.db) }
    const c = { ctx, version: 'dev', webAppUrl: WEB }
    // Telegram takes no button to it, and would refuse the whole reply.
    addOrigin(ctx.db, WEB, 'http://localhost:5173')
    const kept = () => ({
      login: ctx.db.select().from(loginTokens).all(),
      passkey: ctx.db.select().from(passkeyTokens).all(),
    })
    for (const command of ['login', 'passkey'] as const) {
      const reply = handle(c, request(viewer, { command }))
      expect(buttonsOf(reply).map((b) => new URL(b.url).origin)).toEqual([
        'https://midden.test',
      ])
      expect(kept()[command].map((row) => row.origin)).toEqual([
        'https://midden.test',
      ])
      // The admin's stay when the viewer's reply could not be sent.
      handle(c, request(admin, { command }))
      reply.unsent!()
      expect(kept()[command].map((row) => row.userId)).toEqual([admin.userId])
    }
    // The login page on the http domain names it: said, with no link made.
    ctx.db.delete(loginTokens).run()
    expect(
      handle(
        c,
        request(admin, {
          command: 'start',
          arg: loginStartParam('http://localhost:5173'),
        }),
      ),
    ).toEqual({ text: '网页地址不是 https，无法发送链接。' })
    // No https domain at all: said, with no link made.
    const local = { ctx, version: 'dev', webAppUrl: 'http://localhost:5173/' }
    ctx.db.delete(passkeyTokens).run()
    for (const command of ['login', 'passkey'])
      expect(handle(local, request(admin, { command }))).toEqual({
        text: '网页地址不是 https，无法发送链接。',
      })
    expect(kept()).toEqual({ login: [], passkey: [] })
    expect(
      handle({ ctx, version: 'dev' }, request(admin, { command: 'login' }))
        .text,
    ).toBe('网页地址不是 https，无法发送链接。')
  })

  test('a bare /login with WEB_APP_URL on http takes the first https domain', () => {
    const { ctx, admin } = setup(0)
    const c = { ctx, version: 'dev', webAppUrl: 'http://localhost:5173/' }
    addOrigin(ctx.db, c.webAppUrl, 'https://first.test')
    addOrigin(ctx.db, c.webAppUrl, 'https://second.test')
    const reply = handle(c, request(admin, { command: 'login' }))
    expect(buttonsOf(reply).map((b) => new URL(b.url).origin)).toEqual([
      'https://first.test',
    ])
  })

  test('/start login_<id>, the login page’s link to the bot, is /login for that page’s domain', () => {
    const { ctx, admin } = setup(0)
    const viewer: Sender = { role: 'user', userId: addUser(ctx.db) }
    const c = { ctx, version: 'dev', webAppUrl: WEB, miniApp: 'MiddenBot' }
    addOrigin(ctx.db, WEB, 'https://other.test')
    for (const sender of [admin, viewer]) {
      const reply = handle(
        c,
        request(sender, {
          command: 'start',
          arg: loginStartParam('https://other.test'),
        }),
      )
      expect(reply.text).toBe('登录 other.test，10 分钟内有效，只能用一次。')
      const buttons = buttonsOf(reply)
      expect(buttons).toHaveLength(1)
      expect(buttons[0]!.url).toMatch(
        /^https:\/\/other\.test\/login#[A-Za-z\d]{43}$/,
      )
    }
    expect(
      ctx.db
        .select({ user: loginTokens.userId, origin: loginTokens.origin })
        .from(loginTokens)
        .all()
        .toSorted((a, b) => a.user.localeCompare(b.user)),
    ).toEqual(
      [admin.userId, viewer.userId]
        .toSorted()
        .map((user) => ({ user, origin: 'https://other.test' })),
    )
    // An older page's bare `login` is /login.
    expect(
      buttonsOf(
        handle(c, request(viewer, { command: 'start', arg: 'login' })),
      ).map((b) => new URL(b.url).origin),
    ).toEqual(['https://midden.test'])
    // A domain that is not the web app's: said, no link, the last kept.
    const unknown = handle(
      c,
      request(viewer, {
        command: 'start',
        arg: loginStartParam('https://elsewhere.test'),
      }),
    )
    expect(unknown).toEqual({
      text: '无法识别要登录的网页地址，请从网页的登录页重新打开。',
    })
    expect(ctx.db.select().from(loginTokens).all()).toHaveLength(2)
    // Any other parameter, and none, is the plain /start.
    for (const arg of ['', 'Login', 'login now', 'x'])
      expect(
        handle(c, request(viewer, { command: 'start', arg })).text,
      ).toContain('/start — 开始使用')
    // Only /start takes it.
    expect(
      handle(c, request(viewer, { command: 'help', arg: 'login' })).text,
    ).toContain('/help — 查看使用帮助')
    // Not in a group; and whoever is not bound gets the pointer, no link.
    const param = loginStartParam('https://midden.test')
    expect(
      handle(c, request(admin, { command: 'start', arg: param, group: true }))
        .text,
    ).toBe('请在私聊中使用此命令。')
    expect(
      handle(c, request(undefined, { command: 'start', arg: param })).text,
    ).toBe('先在网页的「设置 → 登录方式」中绑定 Telegram。')
    expect(ctx.db.select().from(loginTokens).all()).toHaveLength(2)
  })

  test('anyone else is pointed to Settings to bind Telegram', () => {
    const { ctx } = setup(0)
    for (const command of ['start', 'save', 'help', 'usage'])
      expect(
        handle(
          { ctx, version: 'dev', webAppUrl: `${WEB}?v=2` },
          request(undefined, { command }),
        ),
      ).toEqual({
        text: '先在网页的「设置 → 登录方式」中绑定 Telegram。',
        keyboard: [
          [
            {
              text: '打开设置',
              url: 'https://midden.test/settings/login?v=2',
            },
          ],
        ],
      })
    // A local web app is no address for a button.
    expect(
      handle(
        { ctx, version: 'dev', webAppUrl: 'http://localhost:5173/' },
        request(undefined, {}),
      ).keyboard,
    ).toEqual([])
  })
})
