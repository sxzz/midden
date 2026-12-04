import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  addAccount,
  listAccounts,
  selectAccount,
  type AccountsContext,
} from '#accounts/accounts.ts'
import { captures } from '#db/schema.ts'
import { createInstagramPlatform } from '#platforms/instagram/index.ts'
import { createThreadsPlatform } from '#platforms/threads/index.ts'
import { CaptureStrategy } from '#platforms/threads/strategy.ts'
import {
  accountFixture,
  code,
  post,
  webFixture,
  type Seen,
} from '#platforms/threads/test-fixtures.ts'
import { testContext } from '#testing/context.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { captureURL } from './records.ts'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const ID = '3100000000000000170'
const URL_ = `https://www.threads.com/@fixture.writer/post/${code(ID)}`

/**
 * Threads, whose post page sends visitors to the login page, beside an
 * Instagram whose account check needs no network.
 */
function setup() {
  const seen: Seen[] = []
  const web = webFixture(
    { posts: { [code(ID)]: { location: '/login/' } } },
    seen,
  )
  const account = accountFixture(
    {
      replies: {
        [ID]: {
          status: 'ok',
          containing_thread: { thread_items: [{ post: post(ID) }] },
        },
      },
    },
    seen,
  )
  const fetcher: typeof fetch = (input, init) =>
    new URL(String(input)).hostname === 'i.instagram.com'
      ? account(input, init)
      : web(input, init)
  const instagram = createInstagramPlatform()
  ctx = testContext({
    platforms: [
      {
        ...instagram,
        checkConnection: async () => ({
          accountId: '9100',
          username: 'fixture.reader',
        }),
      },
      createThreadsPlatform(new CaptureStrategy(fetcher)),
    ],
    handlers: captureHandlers,
  })
  ctx.queue.start()
  return { ctx, seen }
}

const cookie = new TextEncoder().encode(
  'sessionid=9100%3Afixture%3Atoken; csrftoken=fixture-csrf; ds_user_id=9100',
)

describe('Threads reads through the Instagram account', () => {
  test('the accounts page lists it under Instagram, which chooses for both', async () => {
    const { ctx } = setup()
    const { id } = await addAccount(ctx, 'instagram', { credential: cookie })
    const { platforms } = listAccounts(ctx)
    expect(platforms.map((p) => p.id)).not.toContain('threads')
    expect(platforms.find((p) => p.id === 'instagram')).toMatchObject({
      selected: id,
      readsFor: ['Threads'],
    })
    expect(() => selectAccount(ctx, 'threads', id)).toThrow()
  })

  test('a post hidden from visitors is read with the selected Instagram account', async () => {
    const { ctx, seen } = setup()
    const { id } = await addAccount(ctx, 'instagram', { credential: cookie })
    const job = captureURL(ctx, URL_, adminId(ctx.db))
    expect(job.accessScope).toBe(`connection:${id}`)
    await ctx.queue.drain()
    // Without the account first; with it once Threads asks for a login.
    expect(seen.map((s) => new URL(s.url).hostname)).toEqual([
      'www.threads.com',
      'i.instagram.com',
    ])
    expect(seen[1]!.headers.get('cookie')).toContain(
      'sessionid=9100%3Afixture%3Atoken',
    )
    // Read: only the avatar's download, which no test server answers, is left.
    const capture = ctx.db
      .select()
      .from(captures)
      .where(eq(captures.id, job.id))
      .get()!
    expect(capture.providerId).toBe('instagram-session')
    expect(['downloading', 'complete']).toContain(capture.state)
  })

  test('without an account, it says one is needed', async () => {
    const { ctx, seen } = setup()
    const job = captureURL(ctx, URL_, adminId(ctx.db))
    expect(job.accessScope).toBe('public')
    await ctx.queue.drain()
    expect(seen.map((s) => new URL(s.url).hostname)).toEqual([
      'www.threads.com',
    ])
    expect(
      ctx.db.select().from(captures).where(eq(captures.id, job.id)).get(),
    ).toMatchObject({ state: 'failed' })
  })
})
