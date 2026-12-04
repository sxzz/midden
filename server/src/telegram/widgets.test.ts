import { Buffer } from 'node:buffer'
import { deflateSync } from 'node:zlib'
import { eq } from 'drizzle-orm'
import { GrammyError, type Api } from 'grammy'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { captureHandlers } from '#capture/handlers.ts'
import { resolveOptions } from '#capture/options.ts'
import { collectionProgress } from '#capture/records.ts'
import { submit } from '#capture/submit.ts'
import { captures, telegramDeliveries } from '#db/schema.ts'
import { writeJobControl } from '#jobs/control.ts'
import { testContext } from '#testing/context.ts'
import { fakePlatform, postGraph } from '#testing/fake-platform.ts'
import { addUser } from '#testing/users.ts'
import { adminId } from '#users/users.ts'
import { DeliveryWorker, enqueueDelivery, WIDGET_EVERY } from './delivery.ts'
import { Media } from './media.ts'
import { PROGRESS_HTML, USAGE_HTML } from './widget-html.ts'
import { widgetAnswer } from './widget-queries.ts'
import {
  progressData,
  usageData,
  WIDGET_DATA,
  type ProgressData,
  type UsageData,
} from './widgets.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Sender } from './commands.ts'
import type { ProgressInput } from './presentation.ts'

let ctx: AccountsContext | undefined
let release = () => {}
afterEach(async () => {
  release()
  await ctx?.queue.stop()
  ctx = undefined
})

const progress = (patch: Partial<ProgressInput> = {}): ProgressInput => ({
  submissionId: 's1',
  collectionId: 'c1',
  url: 'https://fake.test/u/someone',
  input: 'https://fake.test/u/someone',
  rootState: 'complete',
  rootError: '',
  total: 10,
  complete: 4,
  partial: 1,
  failed: 2,
  known: 0,
  done: false,
  stopped: false,
  paused: false,
  limited: 0,
  pageError: false,
  reasons: [],
  ...patch,
})

const parse = <T>(json: string) => JSON.parse(json) as T

describe('widget html', () => {
  test('fits what Telegram takes: 32768 bytes, 4096 compressed', () => {
    for (const html of [PROGRESS_HTML, USAGE_HTML]) {
      expect(Buffer.byteLength(html)).toBeLessThanOrEqual(32_768)
      expect(deflateSync(html, { level: 9 }).byteLength).toBeLessThanOrEqual(
        4096,
      )
      // Self-contained: nothing fetched from anywhere.
      expect(html).not.toMatch(/\bsrc=|@import|url\(|fetch\(|XMLHttpRequest/)
    }
  })
})

describe('progress data', () => {
  test('running: counts and a stop button, no way to open it yet', () => {
    const data = parse<ProgressData>(
      progressData(progress(), {
        miniApp: 'MiddenBot',
        platform: 'Fake',
        pages: 2,
      }),
    )
    expect(data).toEqual({
      h: '正在采集…',
      u: 'https://fake.test/u/someone',
      n: '在 Fake 查看',
      t: 10,
      c: 4,
      p: 1,
      f: 2,
      k: 0,
      r: 3,
      g: '已读取 2 页',
      run: 1,
    })
  })

  test('ended: opens the collection in the Mini App', () => {
    const data = parse<ProgressData>(
      progressData(
        progress({ done: true, complete: 8, failed: 2, partial: 0 }),
        {
          miniApp: 'MiddenBot',
        },
      ),
    )
    expect(data).toMatchObject({ h: '采集完成', r: 0 })
    expect(data.run).toBeUndefined()
    expect(data.o).toBe('https://t.me/MiddenBot?startapp=c_c1')
    expect(
      parse<ProgressData>(progressData(progress({ stopped: true }))).h,
    ).toBe('采集已中止')
  })

  test('always within 1024 bytes: reasons go first, then the error', () => {
    const long = '很长的原因'.repeat(40)
    const json = progressData(
      progress({
        url: `https://fake.test/u/${'名'.repeat(400)}`,
        rootState: 'failed',
        rootError: '错误'.repeat(200),
        reasons: Array.from({ length: 5 }, (_, i) => ({
          reason: `${i}${long}`,
          count: i + 1,
        })),
      }),
      { miniApp: 'MiddenBot', platform: 'Fake' },
    )
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(WIDGET_DATA)
    const data = parse<ProgressData>(json)
    expect(data.h).toBe('动态列表获取失败')
    expect(data.rs).toBeUndefined()
    expect(data.e!.length).toBeLessThanOrEqual(41)
    expect(data.u.startsWith('https://fake.test/u/名')).toBe(true)
  })
})

/**
 * A profile of two posts on one page: the first saved at once, the second
 * held until `release()`.
 */
function profileSetup() {
  let reached = false
  const { promise: held, resolve } = Promise.withResolvers<void>()
  release = resolve
  ctx = testContext({
    platforms: [
      fakePlatform({
        current: async (req) => {
          if (req.kind === 'post') {
            if (req.externalId === '2') {
              reached = true
              await held
            }
            return {
              text: `post ${req.externalId}`,
              graph: postGraph(req.externalId, {}),
            }
          }
          return {
            text: 'profile',
            relatedTargets: [1, 2].map((id) => ({
              url: `https://fake.test/p/${id}`,
              refreshAfterSeconds: 0,
              updatedAt: '',
              publishedAt: '2026-01-01T00:00:00Z',
              mediaTypes: [] as string[],
              postType: 'post',
              prefetch: Buffer.alloc(0),
              listedAt: '',
              pinned: false,
            })),
            nextPageCursor: '',
          }
        },
      }),
    ],
    handlers: captureHandlers,
  })
  ctx.queue.start()
  return { ctx, reached: () => reached }
}

/** Telegram, recording calls; `sendWidget` refused when asked to be. */
function widgetApi(refuse = false) {
  const calls: { method: string; args: unknown[] }[] = []
  let next = 100
  const record =
    (method: string, result: () => unknown = () => true) =>
    async (...args: unknown[]) => {
      calls.push({ method, args })
      return result()
    }
  const api = {
    sendWidget: record('sendWidget', () => {
      if (refuse)
        throw new GrammyError(
          'Call to sendWidget failed!',
          { ok: false, error_code: 400, description: 'Bad Request: refused' },
          'sendWidget',
          {},
        )
      return { message_id: next++ }
    }),
    editMessageWidgetData: record('editMessageWidgetData'),
    editMessageCaption: record('editMessageCaption'),
    sendMessage: record('sendMessage', () => ({ message_id: next++ })),
    sendRichMessage: record('sendRichMessage', () => ({
      message_id: next++,
    })),
    editMessageText: record('editMessageText'),
    deleteMessage: record('deleteMessage'),
  }
  return { api: api as unknown as Api, calls }
}

async function startProfile(refuse = false) {
  const { ctx, reached } = profileSetup()
  const user = addUser(ctx.db)
  const job = submit(ctx, {
    userId: user,
    url: 'https://fake.test/u/someone',
    options: resolveOptions({ count: 2 }),
  })
  await vi.waitFor(
    () => {
      expect(reached()).toBe(true)
      expect(collectionProgress(ctx.db, job.submissionId).complete).toBe(1)
    },
    { timeout: 3000 },
  )
  enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
  let now = Date.now()
  const { api, calls } = widgetApi(refuse)
  const worker = new DeliveryWorker({
    ctx,
    api,
    media: new Media({ api, db: ctx.db, blobs: ctx.blobs, botId: '1' }),
    miniApp: 'MiddenBot',
    now: () => now,
  })
  const reopen = () =>
    enqueueDelivery(ctx, { ref: job.submissionId, chatId: '42' })
  return {
    ctx,
    calls,
    worker,
    user,
    submissionId: job.submissionId,
    reopen,
    advance: (ms: number) => (now += ms),
  }
}

const methods = (calls: { method: string }[]) => calls.map((c) => c.method)
const chatData = (call: { args: unknown[] }) =>
  parse<ProgressData>((call.args.at(-1) as { chat_data: string }).chat_data)

describe('progress panel', () => {
  test('one panel, edited at most every few seconds, at once when it ends', async () => {
    const { ctx, calls, worker, reopen, advance } = await startProfile()
    await worker.runDue()
    expect(methods(calls)).toEqual(['sendWidget'])
    const [chat, html, options] = calls[0]!.args as [
      string,
      string,
      { chat_data: string; caption: string; allow_queries: boolean },
    ]
    expect(chat).toBe('42')
    expect(html).toBe(PROGRESS_HTML)
    expect(options.allow_queries).toBe(true)
    // What clients without widgets show.
    expect(options.caption).toMatch(/^正在采集…/)
    expect(chatData(calls[0]!)).toMatchObject({ c: 1, r: 1, run: 1 })
    expect(ctx.db.select().from(telegramDeliveries).get()).toMatchObject({
      widget: true,
      messageId: 100,
    })

    // Paused meanwhile: a change, but too soon to show.
    writeJobControl(ctx.db, { paused: true, types: [] })
    calls.length = 0
    advance(1000)
    reopen()
    await worker.runDue()
    expect(calls).toEqual([])

    advance(WIDGET_EVERY)
    reopen()
    await worker.runDue()
    expect(methods(calls)).toEqual([
      'editMessageWidgetData',
      'editMessageCaption',
    ])
    expect(chatData(calls[0]!).h).toBe('已暂停')
    expect(calls[0]!.args.slice(0, 2)).toEqual(['42', 100])

    // Nothing new: nothing edited.
    calls.length = 0
    advance(WIDGET_EVERY)
    reopen()
    await worker.runDue()
    expect(calls).toEqual([])

    // Its end shows at once, with the way into the Mini App.
    writeJobControl(ctx.db, { paused: false, types: [] })
    release()
    await ctx.queue.drain()
    advance(10)
    reopen()
    await worker.runDue()
    expect(methods(calls)).toEqual([
      'editMessageWidgetData',
      'editMessageCaption',
    ])
    const end = chatData(calls[0]!)
    expect(end).toMatchObject({ h: '采集完成', c: 2, r: 0 })
    expect(end.run).toBeUndefined()
    expect(end.o).toMatch(/^https:\/\/t\.me\/MiddenBot\?startapp=c_/)
    expect(ctx.db.select().from(telegramDeliveries).get()!.state).toBe('done')
  })

  test('where Telegram refuses a widget, the text progress goes on', async () => {
    const { ctx, calls, worker } = await startProfile(true)
    await worker.runDue()
    expect(methods(calls)).toEqual(['sendWidget', 'sendRichMessage'])
    expect(ctx.db.select().from(telegramDeliveries).get()!.widget).toBe(false)
  })
})

describe('widget queries', () => {
  test('stop and retry: the capture of the panel that asks, its owner’s alone', async () => {
    const { ctx, worker, user, submissionId } = await startProfile()
    await worker.runDue()
    const c = { ctx, version: 'dev' }
    const ask = (sender: Sender, data: string, messageId = 100) =>
      parse<{ m?: string; e?: string }>(
        widgetAnswer(c, sender, { chatId: '42', messageId, data }),
      )
    const owner: Sender = { role: 'user', userId: user }
    const other: Sender = { role: 'user', userId: addUser(ctx.db) }
    expect(ask(other, 'stop')).toEqual({ e: '操作失败。' })
    expect(ask(owner, 'stop', 99)).toEqual({ e: '操作失败。' })
    expect(ask(owner, 'nonsense')).toEqual({ e: '操作失败。' })
    expect(ask(owner, 'retry')).toEqual({ m: '没有可以重试的项。' })
    expect(ask(owner, 'stop')).toEqual({ m: '已中止。' })
    expect(collectionProgress(ctx.db, submissionId).stopped).toBe(true)
    // The panel follows at once.
    expect(ctx.db.select().from(telegramDeliveries).get()!.state).toBe(
      'pending',
    )
  })

  test('the /usage panel’s fresh figures, in the reader’s days', async () => {
    const { ctx } = profileSetup()
    release()
    const admin: Sender = { role: 'admin', userId: adminId(ctx.db) }
    submit(ctx, { userId: admin.userId, url: 'https://fake.test/p/9' })
    await ctx.queue.drain()
    const data = parse<UsageData>(
      widgetAnswer({ ctx, version: 'dev' }, admin, {
        chatId: '42',
        messageId: 1,
        data: `u:${new Date().getTimezoneOffset()}`,
      }),
    )
    expect(data).toMatchObject({ p: '1', a: '0' })
    expect(data.j).toHaveLength(2)
    expect(data.d).toHaveLength(7)
    expect(data.d.at(-1)![1]).toBe(1)
  })
})

describe('usage data', () => {
  test('captures per day over the last seven, by the reader’s midnight', async () => {
    const { ctx } = profileSetup()
    release()
    for (const id of [1, 2, 3, 4])
      submit(ctx, { userId: adminId(ctx.db), url: `https://fake.test/p/${id}` })
    await ctx.queue.drain()
    // 2026-03-10 10:00 UTC; the reader 8 hours ahead (UTC+8: -480).
    const now = Date.UTC(2026, 2, 10, 10)
    const ids = ctx.db.select({ id: captures.id }).from(captures).all()
    const at = (id: string, time: number) =>
      ctx!.db
        .update(captures)
        .set({ createdAt: new Date(time) })
        .where(eq(captures.id, id))
        .run()
    // 17:00 UTC on the 9th is the 10th at 01:00 in UTC+8.
    at(ids[0]!.id, Date.UTC(2026, 2, 9, 17))
    at(ids[1]!.id, Date.UTC(2026, 2, 9, 12))
    at(ids[2]!.id, Date.UTC(2026, 2, 4, 1))
    // Older than the week: not shown.
    at(ids[3]!.id, Date.UTC(2026, 2, 3, 1))
    const local = parse<UsageData>(usageData(ctx.db, -480, now))
    expect(local.d).toEqual([
      ['3/4', 1],
      ['3/5', 0],
      ['3/6', 0],
      ['3/7', 0],
      ['3/8', 0],
      ['3/9', 1],
      ['3/10', 1],
    ])
    const utc = parse<UsageData>(usageData(ctx.db, 0, now))
    expect(utc.d.map(([, n]) => n)).toEqual([1, 0, 0, 0, 0, 2, 0])
    expect(utc.p).toBe('4')
    writeJobControl(ctx.db, { paused: true, types: [] })
    expect(parse<UsageData>(usageData(ctx.db, 0, now)).ps).toBe(1)
    expect(Buffer.byteLength(usageData(ctx.db, 0, now))).toBeLessThanOrEqual(
      WIDGET_DATA,
    )
  })
})
