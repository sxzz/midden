import { Buffer } from 'node:buffer'
import { eq } from 'drizzle-orm'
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
const GIF = Buffer.from('GIF89a\u{1}\u{0}\u{1}\u{0}\u{0}\u{0}\u{0}', 'latin1')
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

const hasMedia = (rich: unknown) =>
  (rich as { blocks: { type: string }[] }).blocks.some(
    (b) => b.type === 'photo' || b.type === 'collage',
  )

/** Telegram refusing a request, as it does a rich message it won't take. */
const refusal = (method: string, code = 400) =>
  new GrammyError(
    `Call to ${method} failed!`,
    { ok: false, error_code: code, description: 'Bad Request: refused' },
    method,
    {},
  )

/** A Telegram API that records calls and hands out message ids. */
function fakeApi(
  options: {
    refuseRich?: boolean
    refuseEphemeral?: boolean
    /** Files that fail (Telegram down) before one goes. */
    fileOutages?: number
    /** Telegram will not edit a text message into one with media. */
    refuseMediaEdit?: boolean
    /** Sends to this chat are never answered until `release`d. */
    hang?: string
  } = {},
) {
  let outages = options.fileOutages ?? 0
  const hung = Promise.withResolvers<void>()
  const calls: { method: string; args: unknown[] }[] = []
  let next = 100
  const record =
    (
      method: string,
      result: (args: unknown[]) => unknown = () => ({ message_id: next++ }),
    ) =>
    async (...args: unknown[]) => {
      calls.push({ method, args })
      if (options.hang !== undefined && args[0] === options.hang)
        await hung.promise
      return result(args)
    }
  // An ephemeral message has no id everyone knows, but its own; a bot
  // that is not the group's admin may not send one.
  const sentId = (args: unknown[]) => {
    const ephemeral = (
      args[2] as { ephemeral_message_parameters?: unknown } | undefined
    )?.ephemeral_message_parameters
    if (ephemeral && options.refuseEphemeral) throw refusal('sendMessage')
    return ephemeral
      ? { message_id: 0, ephemeral_message_id: next++ }
      : { message_id: next++ }
  }
  const api = {
    sendMessage: record('sendMessage', sentId),
    sendRichMessage: record('sendRichMessage', (args) => {
      if (options.refuseRich) throw refusal('sendRichMessage')
      return { ...sentId(args), rich_message: { blocks: richBlocks(args[1]) } }
    }),
    // A rich edit answers with the message, as Telegram does: its media
    // with their file ids.
    editMessageText: record('editMessageText', (args) => {
      const rich = args[2]
      if (typeof rich !== 'object') return true
      if (options.refuseRich || (options.refuseMediaEdit && hasMedia(rich)))
        throw refusal('editMessageText')
      return { message_id: args[1], rich_message: { blocks: richBlocks(rich) } }
    }),
    editMessageMedia: record('editMessageMedia', (args) => {
      if (options.refuseMediaEdit) throw refusal('editMessageMedia')
      return {
        message_id: args[1],
        photo: [{ file_id: 'edited-id', width: 1, height: 1 }],
      }
    }),
    editEphemeralMessageText: record('editEphemeralMessageText', () => true),
    deleteEphemeralMessage: record('deleteEphemeralMessage', () => true),
    deleteMessage: record('deleteMessage', () => true),
    editMessageReplyMarkup: record('editMessageReplyMarkup', () => true),
    sendPhoto: record('sendPhoto', () => ({
      message_id: next++,
      photo: [{ file_id: 'photo-id', width: 1, height: 1 }],
    })),
    sendDocument: record('sendDocument', () => {
      if (outages-- > 0) throw refusal('sendDocument', 502)
      return {
        message_id: next++,
        document: { file_id: 'document-id', file_unique_id: 'd' },
      }
    }),
    sendMediaGroup: record('sendMediaGroup', (args) =>
      (args[1] as unknown[]).map(() => ({ message_id: next++ })),
    ),
  }
  return { api: api as unknown as Api, calls, release: hung.resolve }
}

function setup(
  images: number,
  options: {
    fail?: boolean
    refuseRich?: boolean
    refuseEphemeral?: boolean
    fileOutages?: number
    refuseMediaEdit?: boolean
    text?: string
    /** GIFs after the images: files, which no rich message holds. */
    gifs?: number
    hang?: string
    limitMs?: number
  } = {},
) {
  const total = images + (options.gifs ?? 0)
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: (req) => {
          if (options.fail)
            throw new FakeFailure(status.PERMISSION_DENIED, 'no access')
          return {
            text: options.text ?? 'hello',
            authorName: 'Author',
            resources: Array.from({ length: total }, (_, i) => ({
              url: `https://m.test/${i}.${i < images ? 'jpg' : 'gif'}`,
              kind: 'image',
              immutableKey: '',
              altText: '',
              sensitive: false,
              purpose: '',
            })),
            graph: postGraph(req.externalId, {}, undefined, {
              resourceIndices: Array.from({ length: total }, (_, i) => i),
            }),
          }
        },
      }),
    ],
    handlers: captureHandlers,
    fetch: async (input) =>
      new Response(
        Buffer.concat([
          String(input).endsWith('.gif') ? GIF : JPEG,
          Buffer.from(String(input)),
        ]),
      ),
  })
  ctx.queue.start()
  const { api, calls, release } = fakeApi(options)
  const worker = new DeliveryWorker({
    ctx,
    api,
    ...(options.limitMs ? { limitMs: options.limitMs } : {}),
    media: new Media({
      api,
      db: ctx.db,
      blobs: ctx.blobs,
      botId: '1',
    }),
    miniApp: 'MiddenBot',
  })
  const admin: Sender = { role: 'admin', userId: adminId(ctx.db) }
  return { ctx, worker, calls, admin, release }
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

/** The kinds of blocks of a rich message sent or edited. */
const blockTypes = (call: { method: string; args: unknown[] }) =>
  (
    call.args[CONTENT[call.method]!] as { blocks: { type: string }[] }
  ).blocks.map((b) => b.type)

/** Run the deliveries again now, as their next turn would. */
async function again(ctx: AccountsContext, worker: DeliveryWorker) {
  ctx.db
    .update(telegramDeliveries)
    .set({ nextAt: new Date(0) })
    .run()
  await worker.runDue()
}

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
    // button is under the message, not in it.
    expect(buttons(calls[0]!)).toEqual([
      {
        text: '在小程序查看进度',
        url: `https://t.me/MiddenBot?startapp=r_${submission}`,
      },
    ])
    expect(blockTypes(calls[0]!)).toEqual(['paragraph'])
    await ctx.queue.drain()
    ctx.db
      .update(telegramDeliveries)
      .set({ nextAt: new Date(0) })
      .run()
    await worker.runDue()
    const edit = calls.at(-1)!
    expect(edit.method).toBe('editMessageText')
    // The post as it is: no id, no quote; its buttons under it, given
    // again with the edit.
    expect(read(edit).text).toBe('Author：\nhello')
    expect(JSON.stringify(edit.args[2])).not.toContain('blockquote')
    expect(blockTypes(edit)).toEqual(['paragraph'])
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

  test('a delivery Telegram never answers holds up none of the others, and is not run twice at once', async () => {
    const { ctx, worker, calls, release } = setup(0, {
      hang: 'stuck',
      limitMs: 50,
    })
    const job = submit(ctx, {
      userId: adminId(ctx.db),
      url: 'https://fake.test/p/1',
    })
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: 'stuck' })
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
    const sentTo = () => calls.map((c) => c.args[0])
    await worker.runDue()
    expect(sentTo()).toEqual(['stuck', '42'])
    // Tried again later, as a failure is.
    const stuck = () =>
      ctx.db
        .select()
        .from(telegramDeliveries)
        .where(eq(telegramDeliveries.chatId, 'stuck'))
        .get()!
    expect(stuck()).toMatchObject({ state: 'pending', failures: 1 })
    expect(stuck().nextAt.getTime()).toBeGreaterThan(Date.now())
    // Due again while its call still waits: left alone.
    const due = () =>
      ctx.db
        .update(telegramDeliveries)
        .set({ nextAt: new Date(0) })
        .where(eq(telegramDeliveries.chatId, 'stuck'))
        .run()
    due()
    await worker.runDue()
    expect(sentTo()).toEqual(['stuck', '42'])
    // Answered at last: it goes on from what was sent.
    release()
    await expect.poll(() => stuck().messageId).not.toBeNull()
    due()
    await worker.runDue()
    expect(sentTo()).toEqual(['stuck', '42', 'stuck'])
    expect(calls.at(-1)!.method).toBe('editMessageText')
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

  /** A capture saved already, then delivered: no status message first. */
  async function delivered(
    images: number,
    options: Parameters<typeof setup>[1] = {},
  ) {
    const t = setup(images, options)
    const job = submit(t.ctx, {
      userId: adminId(t.ctx.db),
      url: 'https://fake.test/p/1',
    })
    await t.ctx.queue.drain()
    enqueueDelivery(t.ctx, { ref: job.submissionId, chatId: '42', replyTo: 5 })
    await t.worker.runDue()
    return t
  }

  /** A capture asked for in the chat: its status message, then the result. */
  async function asked(
    images: number,
    options: Parameters<typeof setup>[1] = {},
  ) {
    const t = setup(images, options)
    handle(
      { ctx: t.ctx, version: 'dev' },
      request(t.admin, { links: ['https://fake.test/p/1'] }),
    )
    await Promise.resolve()
    await t.worker.runDue()
    expect(t.calls.map((c) => c.method)).toEqual(['sendRichMessage'])
    const status = t.ctx.db.select().from(telegramDeliveries).get()!.messageId
    await t.ctx.queue.drain()
    await again(t.ctx, t.worker)
    return { ...t, status }
  }

  const methods = (calls: { method: string }[]) => calls.map((c) => c.method)
  const LABELS = ['原帖', '在小程序中打开']

  test('one photo: one rich message, the photo first, then the text, the buttons under it', async () => {
    const { calls, ctx } = await delivered(1)
    expect(methods(calls)).toEqual(['sendRichMessage'])
    expect(blockTypes(calls[0]!)).toEqual(['photo', 'paragraph'])
    expect(read(calls[0]!)).toMatchObject({
      text: 'Author：\nhello',
      reply_parameters: { message_id: 5 },
    })
    expect(buttons(calls[0]!).map((b) => b.text)).toEqual(LABELS)
    // Its file id is kept, for the next time.
    expect(
      ctx.db.$client.prepare('SELECT file_id FROM telegram_media').all(),
    ).toEqual([{ file_id: 'rich-photo' }])
  })

  test('a photo post: the status message the chat saw is edited into the result, photo, buttons and all', async () => {
    const { calls, ctx, status } = await asked(1)
    // Nothing deleted, nothing new: the same message, now the post.
    expect(methods(calls)).toEqual(['sendRichMessage', 'editMessageText'])
    const edit = calls[1]!
    expect(edit.args[1]).toBe(status)
    expect(blockTypes(edit)).toEqual(['photo', 'paragraph'])
    expect(read(edit).text).toBe('Author：\nhello')
    // The keyboard given again with the edit.
    expect(buttons(edit).map((b) => b.text)).toEqual(LABELS)
    expect(
      ctx.db.$client.prepare('SELECT file_id FROM telegram_media').all(),
    ).toEqual([{ file_id: 'rich-photo' }])
    expect(ctx.db.select().from(telegramDeliveries).get()).toMatchObject({
      state: 'done',
      messageId: status,
    })
  })

  test('a status message Telegram will not edit into media goes, and the result is sent anew', async () => {
    const { calls, ctx, status } = await asked(1, { refuseMediaEdit: true })
    expect(methods(calls)).toEqual([
      'sendRichMessage',
      'editMessageText',
      'deleteMessage',
      'sendRichMessage',
    ])
    expect(calls[2]!.args).toEqual(['42', status])
    expect(blockTypes(calls[3]!)).toEqual(['photo', 'paragraph'])
    expect(buttons(calls[3]!).map((b) => b.text)).toEqual(LABELS)
    expect(ctx.db.select().from(telegramDeliveries).get()?.state).toBe('done')
  })

  test('several photos: one collage of up to twelve, more in as even collages', async () => {
    const three = await delivered(3)
    expect(methods(three.calls)).toEqual(['sendRichMessage'])
    const [collage] = (
      three.calls[0]!.args[1] as {
        blocks: { type: string; blocks?: unknown[] }[]
      }
    ).blocks
    expect(collage).toMatchObject({ type: 'collage' })
    expect(collage!.blocks).toHaveLength(3)

    const shapes = async (images: number) => {
      const { calls } = await delivered(images)
      return (
        calls[0]!.args[1] as { blocks: { type: string; blocks?: unknown[] }[] }
      ).blocks.map((b) => (b.type === 'collage' ? b.blocks!.length : b.type))
    }
    expect(await shapes(12)).toEqual([12, 'paragraph'])
    expect(await shapes(13)).toEqual([7, 6, 'paragraph'])
  })

  test('a rich message Telegram refuses: in parts, one photo with the text as its caption and the buttons', async () => {
    const { calls } = await delivered(1, { refuseRich: true })
    expect(methods(calls)).toEqual(['sendRichMessage', 'sendPhoto'])
    expect(calls[1]!.args[2]).toMatchObject({ caption: 'Author：\nhello' })
    expect(
      buttons({ method: 'sendPhoto', args: [calls[1]!.args[2]] }).map(
        (b) => b.text,
      ),
    ).toEqual(LABELS)
  })

  test('refused with an album: the album first, then the text plain with the buttons, no second rich try', async () => {
    const { calls } = await delivered(3, { refuseRich: true })
    expect(methods(calls)).toEqual([
      'sendRichMessage',
      'sendMediaGroup',
      'sendMessage',
    ])
    expect(read(calls[2]!).text).toBe('Author：\nhello')
    expect(buttons(calls[2]!).map((b) => b.text)).toEqual(LABELS)
  })

  test('a file (a GIF): no rich message; the status message becomes the file, the text its caption, the buttons under it', async () => {
    const { calls, status } = await asked(0, { gifs: 1 })
    expect(methods(calls)).toEqual(['sendRichMessage', 'editMessageMedia'])
    const [chat, id, input, other] = calls[1]!.args as [
      string,
      number,
      Record<string, unknown>,
      { reply_markup: { inline_keyboard: { text: string }[][] } },
    ]
    expect([chat, id]).toEqual(['42', status])
    expect(input).toMatchObject({
      type: 'document',
      caption: 'Author：\nhello',
    })
    expect(
      other.reply_markup.inline_keyboard.flat().map((b) => b.text),
    ).toEqual(LABELS)
  })

  test('a status message Telegram will not turn into the file goes, and the file is sent anew', async () => {
    const { calls, status } = await asked(0, {
      gifs: 1,
      refuseMediaEdit: true,
    })
    expect(methods(calls)).toEqual([
      'sendRichMessage',
      'editMessageMedia',
      'deleteMessage',
      'sendDocument',
    ])
    expect(calls[2]!.args).toEqual(['42', status])
    expect(calls[3]!.args[2]).toMatchObject({ caption: 'Author：\nhello' })
  })

  test('a caption too long to merge: the status becomes the file alone, the text follows with the buttons', async () => {
    const { calls } = await asked(0, { gifs: 1, text: 'x'.repeat(1100) })
    expect(methods(calls)).toEqual([
      'sendRichMessage',
      'editMessageMedia',
      'sendRichMessage',
    ])
    const [, , input, other] = calls[1]!.args as [
      unknown,
      unknown,
      Record<string, unknown>,
      unknown,
    ]
    expect(input).not.toHaveProperty('caption')
    // The status message's buttons go with it.
    expect(other).toEqual({ reply_markup: { inline_keyboard: [] } })
    expect(read(calls[2]!).text).toBe(`Author：\n${'x'.repeat(1100)}`)
    expect(buttons(calls[2]!).map((b) => b.text)).toEqual(LABELS)
  })

  test('photos with a file: in parts, the status message goes, the photos an album, the file last with the caption and buttons', async () => {
    const { calls, status } = await asked(2, { gifs: 1 })
    expect(methods(calls)).toEqual([
      'sendRichMessage',
      'deleteMessage',
      'sendMediaGroup',
      'sendDocument',
    ])
    expect(calls[1]!.args).toEqual(['42', status])
    expect(calls[2]!.args[1]).toHaveLength(2)
    for (const item of calls[2]!.args[1] as object[])
      expect(item).not.toHaveProperty('caption')
    expect(calls[3]!.args[2]).toMatchObject({ caption: 'Author：\nhello' })
  })

  test('a part that fails is tried again, what went is not sent twice', async () => {
    const { ctx, worker, calls } = await delivered(2, {
      gifs: 1,
      fileOutages: 1,
    })
    expect(ctx.db.select().from(telegramDeliveries).get()).toMatchObject({
      state: 'pending',
      progress: 1,
      failures: 1,
    })
    await again(ctx, worker)
    expect(methods(calls)).toEqual([
      'sendMediaGroup',
      'sendDocument',
      'sendDocument',
    ])
    expect(ctx.db.select().from(telegramDeliveries).get()?.state).toBe('done')
  })
})

describe('telegram commands', () => {
  const START_REVISIONS = [
    '0123456789abcdef0123456789abcdef01234567',
    // SHA-256 object names are 64 hex.
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  ]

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
        '/p — 预览链接（不保存）',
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
      text: '发送支持的平台链接保存内容（每次最多 200 个），或转发频道的动态。\n/start — 开始使用\n/save — 保存动态\n/p — 预览链接（不保存）\n/usage — 查看收藏库统计\n/passkey — 添加网页登录的通行密钥\n/login — 在浏览器中登录\n/help — 查看使用帮助',
      entities: [],
      keyboard: open,
    })
    // In a group, the admin's: what works there.
    expect(
      handle(c, request(admin, { command: 'help', group: true })).text,
    ).toBe(
      '提到 Bot 并附上支持的平台链接，或使用 /p，查看预览（不保存）；预览下的「收藏」保存到自己的收藏库。\n/p — 预览链接（不保存）\n/preview — 开关本群的链接预览\n/usage — 查看收藏库统计\n/help — 查看使用帮助',
    )
    // Without the Mini App, no button.
    expect(
      handle({ ctx, version: 'abc' }, request(admin, { command: 'help' }))
        .keyboard,
    ).toEqual([])
    for (const revision of START_REVISIONS)
      for (const [version, label] of [
        [revision, '0123456'],
        [`${revision}-dirty`, '0123456-dirty'],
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
            url: `https://github.com/sxzz/midden/commit/${revision}`,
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
