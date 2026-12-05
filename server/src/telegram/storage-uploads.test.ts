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

test('without a storage chat nothing is uploaded', async () => {
  const { calls, uploads } = setup({ storage: false })
  await uploads.upload([asset(1)])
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
  await Promise.all([uploads.upload(album), uploads.upload(single)])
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
  expect(media.richMedia(album, { uploaded: true })?.blocks).toMatchObject([
    { type: 'collage' },
  ])
  expect(media.richMedia(single, { uploaded: true })).toBeDefined()
  // All there: nothing more.
  await uploads.upload(album)
  await uploads.upload(single)
  expect(calls).toHaveLength(2)
})

test('what no rich message could hold is not uploaded', async () => {
  const { calls, uploads } = setup()
  const gif = asset(1, { kind: 'image', mime: 'image/gif' })
  const many = Array.from({ length: 37 }, (_, i) => asset(i + 10))
  const large = [
    asset(30, { size: 30_000_000 }),
    asset(31, { size: 30_000_000 }),
  ]
  for (const list of [[gif], many, large]) await uploads.upload(list)
  expect(calls).toEqual([])
})

test('more than an album holds: albums of at most ten, as even as can be; collages of at most twelve', async () => {
  const { calls, media, uploads } = setup()
  // Twenty-one: three albums; two collages.
  const list = Array.from({ length: 21 }, (_, i) => asset(i + 1))
  await uploads.upload(list)
  expect(calls.map((c) => [c.method, (c.args[1] as unknown[]).length])).toEqual(
    [
      ['sendMediaGroup', 7],
      ['sendMediaGroup', 7],
      ['sendMediaGroup', 7],
    ],
  )
  const blocks = media.richMedia(list, { uploaded: true })!.blocks as {
    type: string
    blocks: unknown[]
  }[]
  expect(blocks.map((b) => [b.type, b.blocks.length])).toEqual([
    ['collage', 11],
    ['collage', 10],
  ])
})

test('a file under way is not uploaded again: a second result waits for the same upload', async () => {
  let release = () => {}
  const held = new Promise((resolve) => (release = () => resolve(undefined)))
  const { calls, media, uploads } = setup({ gate: () => held })
  const list = [asset(1), asset(2)]
  const first = uploads.upload(list)
  // Another post chosen meanwhile, with one of the same files and a new one.
  const second = uploads.upload([asset(2), asset(3)])
  release()
  await Promise.all([first, second])
  expect(calls.map((c) => c.method)).toEqual(['sendMediaGroup', 'sendPhoto'])
  expect(calls[0]!.args[1]).toHaveLength(2)
  expect(media.richMedia(list, { uploaded: true })).toBeDefined()
  expect(
    media.richMedia([asset(2), asset(3)], { uploaded: true }),
  ).toBeDefined()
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
  await uploads.upload(list)
  expect(calls.map((c) => c.method)).toEqual([
    'sendMediaGroup',
    'sendPhoto',
    'sendPhoto',
  ])
  expect(media.richMedia(list, { uploaded: true })).toBeDefined()
  // A file Telegram refuses: logged, and left alone afterwards.
  bad = true
  await uploads.upload([asset(5)])
  await uploads.upload([asset(5)])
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
  await uploads.upload([asset(1)])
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
  await uploads.upload([asset(1)])
  expect(storageChat(db)).toMatchObject({ problem: STORAGE_PROBLEM.gone })
  expect(logged.join('')).toContain('telegram storage chat unusable')
  await uploads.upload([asset(2)])
  expect(calls).toHaveLength(1)
})
