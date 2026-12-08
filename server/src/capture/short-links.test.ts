// Short links read as their targets, over the made-up platform with
// made-up codes.
import { count } from 'drizzle-orm'
import { pino } from 'pino'
import { afterEach, expect, test } from 'vitest'
import { shortLinks as shortLinksTable } from '#db/schema.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import { FakeFailure, fakePlatform } from '#testing/fake-platform.ts'
import { postLink, postLinks } from './article-links.ts'
import type { CaptureContext } from './context.ts'

const SHORT = 'https://fake.test/s/abc'
const POST = 'https://fake.test/p/101'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/**
 * The made-up platform with short links at `/s/<code>`, which `answer`
 * expands; each expansion asked is recorded in `asked`.
 */
function setup(
  answer: (url: string) => Promise<string | undefined> = async (url) =>
    url === SHORT ? POST : undefined,
) {
  const asked: string[] = []
  ctx = testContext({
    logger: pino({ level: 'silent' }),
    platforms: [
      {
        ...fakePlatform({ current: () => ({}) }),
        shortLinks: {
          normal: (url) => {
            const code = /^https?:\/\/fake\.test\/s\/(\w+)\/?(?:\?.*)?$/.exec(
              url,
            )?.[1]
            return code && `https://fake.test/s/${code}`
          },
          expand: (url) => {
            asked.push(url)
            return answer(url)
          },
        },
      },
    ],
  })
  return { ctx, asked }
}

const kept = (c: CaptureContext) =>
  c.db.select({ n: count() }).from(shortLinksTable).get()!.n

test('a short link is expanded once, in its normal form, and then known', async () => {
  const { ctx, asked } = setup()
  // Two asking at once wait for one expansion; other links pass through.
  expect(
    await postLinks(ctx, [SHORT, `${SHORT}/?share=1`, POST, 'https://a.test/']),
  ).toEqual([POST, POST, POST, 'https://a.test/'])
  expect(asked).toEqual([SHORT])
  expect(kept(ctx)).toBe(1)
  expect(await postLink(ctx, SHORT)).toBe(POST)
  expect(asked).toHaveLength(1)
})

test('expanded whether or not accounts may be asked: it needs none', async () => {
  const { ctx, asked } = setup()
  expect(await postLink(ctx, SHORT, { ask: false })).toBe(POST)
  expect(asked).toEqual([SHORT])
})

test('a target that is not the platform’s, nowhere, or a failure: the link as it is, nothing kept', async () => {
  let answer: string | undefined = 'https://elsewhere.test/p/1'
  let fail = false
  const { ctx, asked } = setup(async () => {
    if (fail) throw new FakeFailure(status.UNAVAILABLE, 'down')
    return answer
  })
  expect(await postLink(ctx, SHORT)).toBe(SHORT)
  // The platform's host, but nothing it captures.
  answer = 'https://fake.test/nothing'
  expect(await postLink(ctx, SHORT)).toBe(SHORT)
  answer = undefined
  expect(await postLink(ctx, SHORT)).toBe(SHORT)
  fail = true
  expect(await postLink(ctx, SHORT)).toBe(SHORT)
  expect(asked).toHaveLength(4)
  expect(kept(ctx)).toBe(0)
})

test('an expansion that takes too long is given up', async () => {
  const { ctx } = setup(
    (url) => new Promise((resolve) => setTimeout(resolve, 1000, url && POST)),
  )
  expect(await postLink(ctx, SHORT, { signal: AbortSignal.timeout(50) })).toBe(
    SHORT,
  )
})
