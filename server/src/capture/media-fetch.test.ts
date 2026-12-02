import { Buffer } from 'node:buffer'
import { afterEach, expect, test } from 'vitest'
import { storeAccount, type AccountsContext } from '#accounts/accounts.ts'
import { SnoozeError } from '#jobs/queue.ts'
import { encodeCredential } from '#platforms/telegram/credential.ts'
import {
  createTelegramPlatform,
  TELEGRAM_PROVIDER,
} from '#platforms/telegram/index.ts'
import { memoryPeers } from '#platforms/telegram/peers.ts'
import {
  CREDENTIAL,
  documentMedia,
  FakeTelegram,
  messageFixture,
  SELF,
} from '#platforms/telegram/test-fixtures.ts'
import { testContext } from '#testing/context.ts'
import { MediaError, safeError } from './errors.ts'
import { fetchSource } from './media-fetch.ts'

// Made-up channel and files; a video Telegram states as 300 MB is read
// in Telegram's "large" queue whatever the fixture's bytes.
const CHANNEL = '1500000001'
const LARGE = 300_000_000

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup(sizes: number[]) {
  const telegram = new FakeTelegram()
  ctx = testContext({
    platforms: [
      createTelegramPlatform({ connector: telegram, peers: memoryPeers() }),
    ],
  })
  const connectionId = storeAccount(
    ctx,
    'telegram',
    TELEGRAM_PROVIDER,
    encodeCredential(CREDENTIAL),
    { accountId: SELF.id, username: SELF.username },
  ).id
  telegram.add(
    { joined: true },
    sizes.map((size, i) =>
      messageFixture(CHANNEL, i + 1, {
        media: documentMedia(`700${i + 1}`, { size }),
      }),
    ),
  )
  const held = new Map<number, () => void>()
  for (const [i] of sizes.entries()) {
    const key = `${CHANNEL}/${i + 1}/700${i + 1}`
    telegram.files.set(key, Buffer.alloc(64, i + 1))
    telegram.holds.set(
      key,
      new Promise((resolve) => held.set(i + 1, () => resolve())),
    )
  }
  const c = ctx
  const fetch = (n: number, stallMs?: number) =>
    fetchSource(
      c,
      {
        url: `https://t.me/c/${CHANNEL}/${n}?file=700${n}`,
        adapterId: 'telegram',
        connectionId,
        userId: null,
      },
      AbortSignal.timeout(5000),
      0,
      stallMs,
    )
  const reading = (n: number) =>
    telegram.read.includes(`${CHANNEL}/${n}/700${n}`)
  return { fetch, release: (n: number) => held.get(n)!(), reading }
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5))
  expect(check()).toBe(true)
}

test('an account reads two large Telegram files at a time; the next waits its turn', async () => {
  const { fetch, release, reading } = setup([LARGE, LARGE, LARGE, 1_000_000])
  const first = fetch(1)
  const second = fetch(2)
  await until(() => reading(1) && reading(2))
  // A third waits as a job (no attempt spent), rather than inside the
  // library while its time runs.
  await expect(fetch(3)).rejects.toBeInstanceOf(SnoozeError)
  // A small file has no turn to wait for.
  release(4)
  expect((await fetch(4)).incoming.size).toBe(64)
  release(1)
  release(2)
  expect((await first).incoming.size).toBe(64)
  expect((await second).incoming.size).toBe(64)
  release(3)
  expect((await fetch(3)).incoming.size).toBe(64)
})

test('a download that receives nothing for a while ends, saying so', async () => {
  const { fetch } = setup([LARGE])
  const error = await fetch(1, 1000).catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(MediaError)
  expect(safeError(error)).toBe('媒体下载中断：1秒没有收到数据')
})

test('a platform failure keeps its reason on the asset', () => {
  expect(safeError(new MediaError('Telegram 连接失败'))).toBe(
    'Telegram 连接失败',
  )
  expect(safeError(new Error('boom'))).toBe('服务内部错误')
})
