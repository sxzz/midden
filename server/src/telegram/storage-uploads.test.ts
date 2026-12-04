import { GrammyError, type Api } from 'grammy'
import { pino } from 'pino'
import { afterEach, expect, test } from 'vitest'
import { testContext } from '#testing/context.ts'
import { Media } from './media.ts'
import { setStorageChat, STORAGE_PROBLEM, storageChat } from './storage-chat.ts'
import { StorageUploads } from './storage-uploads.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { AssetView } from '#library/views.ts'

// A made-up channel.
const CHAT = '-1001234567890'

let ctx: AccountsContext | undefined
let uploads: StorageUploads | undefined
afterEach(async () => {
  uploads?.close()
  uploads = undefined
  await ctx?.queue.stop()
  ctx = undefined
})

const asset = (n: number, extra: Partial<AssetView> = {}): AssetView => ({
  id: `a${n}`,
  position: n,
  state: 'ready',
  sensitive: false,
  size: 1000,
  kind: 'image',
  mime: 'image/jpeg',
  sha256: `hash${n}`,
  ...extra,
})

const refusal = (method: string, code: number, description: string) =>
  new GrammyError(
    `Call to ${method} failed!`,
    {
      ok: false,
      error_code: code,
      description,
      ...(code === 429 ? { parameters: { retry_after: 0 } } : {}),
    },
    method,
    {},
  )

interface Options {
  /** Answers each call after this promise, to hold uploads back. */
  gate?: () => Promise<unknown>
  /** Throws for a call, or answers normally (undefined). */
  fail?: (method: string, files: number) => GrammyError | undefined
  storage?: boolean
}

function setup(options: Options = {}) {
  const logged: string[] = []
  ctx = testContext({
    logger: pino({ level: 'debug' }, { write: (line) => logged.push(line) }),
  })
  if (options.storage !== false)
    setStorageChat(ctx.db, { id: CHAT, type: 'channel', title: '存图' })
  const calls: { method: string; args: unknown[] }[] = []
  let next = 1
  const photo = () => ({
    message_id: next,
    photo: [{ file_id: `photo-${next++}`, width: 1, height: 1 }],
  })
  const record =
    (method: string, answer: (args: unknown[]) => unknown) =>
    async (...args: unknown[]) => {
      calls.push({ method, args })
      await options.gate?.()
      const files = method === 'sendMediaGroup' ? (args[1] as []).length : 1
      const error = options.fail?.(method, files)
      if (error) throw error
      return answer(args)
    }
  const api = {
    sendPhoto: record('sendPhoto', photo),
    sendVideo: record('sendVideo', () => ({
      message_id: next,
      video: { file_id: `video-${next++}` },
    })),
    sendMediaGroup: record('sendMediaGroup', (args) =>
      (args[1] as { type: string }[]).map((m) =>
        m.type === 'video'
          ? { message_id: next, video: { file_id: `video-${next++}` } }
          : photo(),
      ),
    ),
  } as unknown as Api
  const media = new Media({ api, db: ctx.db, blobs: ctx.blobs, botId: '1' })
  uploads = new StorageUploads({ db: ctx.db, logger: ctx.logger, media })
  return { calls, media, uploads, logged, db: ctx.db }
}

test('without a storage chat nothing is uploaded, and nothing waited for', async () => {
  const { calls, uploads } = setup({ storage: false })
  expect(await uploads.prepare([[asset(1)]], 1000)).toBe(true)
  expect(calls).toEqual([])
})

test('missing media go to the storage chat silently, an album at once, and are then a rich message’s', async () => {
  const { calls, media, uploads } = setup()
  const video = asset(3, {
    kind: 'video',
    mime: 'video/mp4',
    width: 640,
    height: 360,
  })
  const album = [asset(1), asset(2), video]
  const single = [asset(4)]
  expect(media.richMedia(album, { uploaded: true })).toBeUndefined()
  expect(await uploads.prepare([album, single], 1000)).toBe(true)
  expect(calls.map((c) => c.method).toSorted()).toEqual([
    'sendMediaGroup',
    'sendPhoto',
  ])
  const group = calls.find((c) => c.method === 'sendMediaGroup')!
  expect(group.args[0]).toBe(CHAT)
  expect(group.args[1]).toMatchObject([
    { type: 'photo' },
    { type: 'photo' },
    { type: 'video', supports_streaming: true, width: 640, height: 360 },
  ])
  expect(group.args[2]).toEqual({ disable_notification: true })
  expect(calls.find((c) => c.method === 'sendPhoto')!.args[2]).toEqual({
    disable_notification: true,
  })
  expect(media.richMedia(album, { uploaded: true })?.block).toMatchObject({
    type: 'collage',
  })
  expect(media.richMedia(single, { uploaded: true })).toBeDefined()
  // All there: nothing more.
  expect(await uploads.prepare([album, single], 1000)).toBe(true)
  expect(calls).toHaveLength(2)
})

test('what no rich message could hold is not uploaded', async () => {
  const { calls, uploads } = setup()
  const gif = asset(1, { kind: 'image', mime: 'image/gif' })
  const many = Array.from({ length: 11 }, (_, i) => asset(i + 10))
  const large = [
    asset(30, { size: 30_000_000 }),
    asset(31, { size: 30_000_000 }),
  ]
  expect(await uploads.prepare([[gif], many, large], 1000)).toBe(true)
  expect(calls).toEqual([])
})

test('a file under way is not uploaded again; an answer gives up waiting while it goes on', async () => {
  let release = () => {}
  const held = new Promise((resolve) => (release = () => resolve(undefined)))
  const { calls, media, uploads } = setup({ gate: () => held })
  const list = [asset(1), asset(2)]
  // The budget runs out: answered without them.
  expect(await uploads.prepare([list], 20)).toBe(false)
  // Another query meanwhile, with one of the same files and a new one.
  const later = uploads.prepare([[asset(2), asset(3)]], 1000)
  release()
  expect(await later).toBe(true)
  expect(calls.map((c) => c.method)).toEqual(['sendMediaGroup', 'sendPhoto'])
  expect(calls[0]!.args[1]).toHaveLength(2)
  // The first upload finished after its answer: the next query has it.
  await expect
    .poll(() => media.richMedia(list, { uploaded: true }))
    .toBeDefined()
})

test('an album Telegram refuses goes file by file; a refused file is not tried again soon', async () => {
  let bad = false
  const { calls, media, uploads, logged } = setup({
    fail: (method, files) =>
      method === 'sendMediaGroup' ||
      (method === 'sendPhoto' && files === 1 && bad)
        ? refusal(method, 400, 'Bad Request: PHOTO_INVALID_DIMENSIONS')
        : undefined,
  })
  const list = [asset(1), asset(2)]
  // Only the album is refused: each one goes by itself.
  expect(await uploads.prepare([list], 1000)).toBe(true)
  expect(calls.map((c) => c.method)).toEqual([
    'sendMediaGroup',
    'sendPhoto',
    'sendPhoto',
  ])
  expect(media.richMedia(list, { uploaded: true })).toBeDefined()
  // A file Telegram refuses: logged, and left alone afterwards.
  bad = true
  expect(await uploads.prepare([[asset(5)]], 1000)).toBe(true)
  expect(await uploads.prepare([[asset(5)]], 1000)).toBe(true)
  expect(calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(3)
  expect(logged.join('')).toContain('telegram refused a storage upload')
  expect(logged.join('')).not.toContain(CHAT)
})

test('Telegram saying to wait: the upload waits and goes again', async () => {
  let limited = 1
  const { calls, media, uploads } = setup({
    fail: (method) =>
      limited-- > 0 ? refusal(method, 429, 'Too Many Requests') : undefined,
  })
  expect(await uploads.prepare([[asset(1)]], 1000)).toBe(true)
  expect(calls).toHaveLength(2)
  expect(media.richMedia([asset(1)], { uploaded: true })).toBeDefined()
})

test('a storage chat the bot was removed from is marked, and no longer used', async () => {
  const { calls, uploads, db, logged } = setup({
    fail: (method) =>
      refusal(
        method,
        403,
        'Forbidden: bot is not a member of the channel chat',
      ),
  })
  expect(await uploads.prepare([[asset(1)]], 1000)).toBe(true)
  expect(storageChat(db)).toMatchObject({ problem: STORAGE_PROBLEM.gone })
  expect(logged.join('')).toContain('telegram storage chat unusable')
  expect(await uploads.prepare([[asset(2)]], 1000)).toBe(true)
  expect(calls).toHaveLength(1)
})
