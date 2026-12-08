// Article links read as their posts, over the made-up platform with
// made-up ids.
import { Buffer } from 'node:buffer'
import { count } from 'drizzle-orm'
import { pino } from 'pino'
import { afterEach, expect, test } from 'vitest'
import { addAccount, type AccountsContext } from '#accounts/accounts.ts'
import { xArticlePosts } from '#db/schema.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import { FakeFailure, fakePlatform } from '#testing/fake-platform.ts'
import { postLink, postLinks } from './article-links.ts'
import { holdConnection } from './fetch.ts'

const ARTICLE = 'https://fake.test/a/900'
const POST = 'https://fake.test/p/101'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/**
 * The made-up platform with articles at `/a/<id>`; `posts` names the post
 * of each, through an account, and is asked as `asked` records.
 */
function setup(
  answer: (id: string) => Promise<string | undefined> = async (id) =>
    ({ '900': '101' })[id],
) {
  const asked: { id: string; credential: string }[] = []
  const base = fakePlatform({ current: () => ({}) })
  ctx = testContext({
    logger: pino({ level: 'silent' }),
    platforms: [
      {
        ...base,
        articles: {
          providerId: 'session',
          idOf: (url) => /^https:\/\/fake\.test\/a\/(\d+)$/.exec(url)?.[1],
          postURL: (id) => `https://fake.test/p/${id}`,
          post: (id, credential) => {
            asked.push({
              id,
              credential: Buffer.from(credential.data).toString(),
            })
            return answer(id)
          },
        },
      },
    ],
  })
  return { ctx, asked }
}

const kept = (c: AccountsContext) =>
  c.db.select({ n: count() }).from(xArticlePosts).get()!.n

test('without an account, an article’s link stays as it is; nothing is asked', async () => {
  const { ctx, asked } = setup()
  expect(await postLink(ctx, ARTICLE)).toBe(ARTICLE)
  expect(asked).toEqual([])
})

test('through the admin’s account, asked once: then known, for everyone', async () => {
  const { ctx, asked } = setup()
  await addAccount(ctx, 'fake', { credential: Buffer.from('secret') })
  // Two asking at once wait for one lookup.
  expect(await postLinks(ctx, [ARTICLE, ARTICLE, POST])).toEqual([
    POST,
    POST,
    POST,
  ])
  expect(asked).toEqual([{ id: '900', credential: 'secret' }])
  expect(kept(ctx)).toBe(1)
  expect(await postLink(ctx, ARTICLE, { ask: false })).toBe(POST)
  expect(await postLink(ctx, ARTICLE)).toBe(POST)
  expect(asked).toHaveLength(1)
})

test('only what is known when asking is not allowed', async () => {
  const { ctx, asked } = setup()
  await addAccount(ctx, 'fake', { credential: Buffer.from('secret') })
  expect(await postLink(ctx, ARTICLE, { ask: false })).toBe(ARTICLE)
  expect(asked).toEqual([])
})

test('no post named, or a failure: the link as it is, nothing kept, asked again next time', async () => {
  let fail = false
  const { ctx, asked } = setup(async () => {
    if (fail) throw new FakeFailure(status.NOT_FOUND, 'gone')
    return
  })
  await addAccount(ctx, 'fake', { credential: Buffer.from('secret') })
  expect(await postLink(ctx, ARTICLE)).toBe(ARTICLE)
  fail = true
  expect(await postLink(ctx, ARTICLE)).toBe(ARTICLE)
  expect(asked).toHaveLength(2)
  expect(kept(ctx)).toBe(0)
})

test('an account busy with a capture is waited for', async () => {
  const { ctx, asked } = setup()
  const { id } = await addAccount(ctx, 'fake', {
    credential: Buffer.from('secret'),
  })
  const release = holdConnection(id)
  const link = postLink(ctx, ARTICLE)
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(asked).toEqual([])
  release()
  expect(await link).toBe(POST)
  expect(asked).toHaveLength(1)
})
