import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  addAccount,
  listAccounts,
  selectAccount,
  type AccountsContext,
} from '#accounts/accounts.ts'
import {
  accountSelections,
  captures,
  jobs,
  library,
  rateLimits,
} from '#db/schema.ts'
import { recordRateLimit } from '#jobs/rate-limits.ts'
import { createInstagramPlatform } from '#platforms/instagram/index.ts'
import { createThreadsPlatform } from '#platforms/threads/index.ts'
import { CaptureStrategy } from '#platforms/threads/strategy.ts'
import {
  code,
  post,
  postPageHtml,
  profile,
  requireLogin,
  webFixture,
  type Seen,
} from '#platforms/threads/test-fixtures.ts'
import { testContext } from '#testing/context.ts'
import { levels, recordingLogger } from '#testing/logs.ts'
import { adminId } from '#users/users.ts'
import { captureHandlers } from './handlers.ts'
import { DEFAULT_OPTIONS } from './options.ts'
import { captureURL } from './records.ts'
import { submit } from './submit.ts'
import type { Logger } from '#log.ts'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const ID = '3100000000000000170'
const POST = `https://www.threads.com/@fixture.writer/post/${code(ID)}`
const PROFILE = 'https://www.threads.com/@fixture.writer'
const NEEDED = '需要先在采集账号中添加并选择 Threads 账号'

/**
 * Threads' web over fixtures, refusing what a request without the
 * account's cookie asks for after the first timeline page, as it refused
 * visitors in prod (2026-12); beside an Instagram whose account check needs
 * no network. `answers` replace the web's for a path.
 */
function setup(logger?: Logger) {
  const answers: Record<string, () => Response> = {}
  const seen: Seen[] = []
  const web = webFixture(
    {
      posts: { [code(ID)]: postPageHtml(post(ID)) },
      profiles: {
        '9001': profile(),
        '9100': { pk: '9100', username: 'fixture.reader' },
      },
      handles: { 'fixture.writer': { pk: '9001', username: 'fixture.writer' } },
      timelines: {
        '': { rows: [[post('3100000000000000171')]], next: 'cursor-2' },
        'cursor-2': { rows: [[post('3100000000000000172')]] },
      },
      answers,
    },
    seen,
  )
  const fetcher: typeof fetch = (input, init) => {
    const signedIn = new Headers(init?.headers)
      .get('cookie')
      ?.includes('sessionid=')
    if (!signedIn && String(init?.body).includes('cursor-2')) {
      seen.push({
        url: String(input),
        method: 'POST',
        name: 'BarcelonaProfileThreadsTabRefetchableDirectQuery',
        headers: new Headers(init?.headers),
      })
      return Promise.resolve(requireLogin())
    }
    return web(input, init)
  }
  ctx = testContext({
    logger,
    platforms: [
      {
        ...createInstagramPlatform(),
        checkConnection: async () => ({
          accountId: '9200',
          username: 'fixture.instagram',
        }),
      },
      createThreadsPlatform(new CaptureStrategy(fetcher), fetcher),
    ],
    handlers: captureHandlers,
  })
  return { ctx, seen, answers }
}

const threadsCookie = new TextEncoder().encode(
  'sessionid=9100%3Afixture%3Atoken; csrftoken=fixture-csrf; ds_user_id=9100',
)
const instagramCookie = new TextEncoder().encode(
  'sessionid=9200%3Aother%3Atoken; csrftoken=other-csrf; ds_user_id=9200',
)
const signedIn = (s: Seen) => !!s.headers.get('cookie')?.includes('9100')
const captureOf = (ctx: AccountsContext, id: string) =>
  ctx.db.select().from(captures).where(eq(captures.id, id)).get()!
const jobOf = (ctx: AccountsContext, id: string) =>
  ctx.db.select().from(jobs).where(eq(jobs.ref, id)).get()
const updateProfile = (ctx: AccountsContext) =>
  captureURL(ctx, PROFILE, adminId(ctx.db), undefined, {
    ...DEFAULT_OPTIONS,
    posts: 'none',
  })

describe('Threads reads with a Threads account of its own', () => {
  test('the accounts page has a Threads section, added by a cookie, without a public source', async () => {
    const { ctx } = setup()
    const { id } = await addAccount(ctx, 'threads', {
      credential: threadsCookie,
    })
    const { platforms, accounts } = listAccounts(ctx)
    expect(platforms.find((p) => p.id === 'threads')).toMatchObject({
      public: false,
      canAdd: true,
      selected: id,
    })
    expect(platforms.find((p) => p.id === 'instagram')).not.toHaveProperty(
      'readsFor',
    )
    expect(accounts.find((a) => a.id === id)).toMatchObject({
      platform: 'threads',
      username: 'fixture.reader',
    })
    // An Instagram account is no Threads account.
    const instagram = await addAccount(ctx, 'instagram', {
      credential: instagramCookie,
    })
    expect(() => selectAccount(ctx, 'threads', instagram.id)).toThrow()
    expect(() => selectAccount(ctx, 'threads', '')).toThrow()
  })

  test('a check Threads refuses says why, and the log keeps its answer but never a secret', async () => {
    const logs = recordingLogger()
    const { ctx, answers } = setup(logs.logger)
    answers['/graphql/query'] = () =>
      new Response(
        '<!DOCTYPE html><script>["DTSGInitialData",[],{"token":"page-secret"}]</script>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      )
    await expect(
      addAccount(ctx, 'threads', { credential: threadsCookie }),
    ).rejects.toMatchObject({
      kind: 'unverified_account',
      message: '账号验证失败：Threads 返回的数据无效（不是 JSON）',
    })
    expect(
      logs.entries.filter((e) => e.msg === 'upstream request failed'),
    ).toMatchObject([
      {
        level: levels.error,
        operation: 'account check',
        platform: 'threads',
        providerId: 'threads-session',
        errorCode: 'UNAVAILABLE',
        upstream: {
          method: 'POST',
          url: 'https://www.threads.com/graphql/query',
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: expect.stringContaining('<!DOCTYPE html>'),
        },
      },
    ])
    const logged = JSON.stringify(logs.entries)
    for (const secret of ['fixture%3Atoken', 'fixture-csrf', 'page-secret'])
      expect(logged).not.toContain(secret)
  })

  test('a post is read with the selected account, every request signed in', async () => {
    const { ctx, seen } = setup()
    const { id } = await addAccount(ctx, 'threads', {
      credential: threadsCookie,
    })
    // The check signed in too.
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(signedIn)).toBe(true)
    seen.length = 0
    ctx.queue.start()
    const job = captureURL(ctx, POST, adminId(ctx.db))
    expect(job.accessScope).toBe(`connection:${id}`)
    await ctx.queue.drain()
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual([
      `/t/${code(ID)}`,
      `/@fixture.writer/post/${code(ID)}`,
    ])
    expect(seen.every(signedIn)).toBe(true)
    expect(captureOf(ctx, job.id).providerId).toBe('threads-session')
    expect(['downloading', 'complete']).toContain(captureOf(ctx, job.id).state)
  })

  test('without a Threads account a capture fails at once', () => {
    const { ctx, seen } = setup()
    expect(() => captureURL(ctx, POST, adminId(ctx.db))).toThrow(NEEDED)
    expect(seen).toEqual([])
  })

  test("a limit is the account's own, never the visitors'", async () => {
    const { ctx, answers } = setup()
    const { id } = await addAccount(ctx, 'threads', {
      credential: threadsCookie,
    })
    answers['/graphql/query'] = () => new Response('', { status: 429 })
    ctx.queue.start()
    const job = updateProfile(ctx)
    await ctx.queue.drain()
    expect(jobOf(ctx, job.id)).toMatchObject({
      attempt: 0,
      rateScope: `threads:session:${id}`,
    })
    expect(ctx.db.select().from(rateLimits).all()).toMatchObject([
      { scope: `threads:session:${id}`, reason: 'HTTP 429' },
    ])
  })
})

describe('captures made before Threads had accounts of its own', () => {
  /**
   * The prod job that looped: a manual profile update queued through the
   * Instagram account (`instagram-session`), waiting for `threads:public`
   * after the web refused its second page to visitors.
   */
  async function oldUpdate(ctx: AccountsContext) {
    const instagram = await addAccount(ctx, 'instagram', {
      credential: instagramCookie,
    })
    // Queued now with whatever source, then made what prod has.
    const threads = await addAccount(ctx, 'threads', {
      credential: threadsCookie,
    })
    const job = updateProfile(ctx)
    const now = Date.now()
    recordRateLimit(
      ctx.db,
      {
        scope: 'threads:public',
        until: now + 1000,
        reason: 'Threads 暂时限制了不登录读取（要求登录）',
      },
      now,
    )
    ctx.db
      .update(captures)
      .set({
        providerId: 'instagram-session',
        connectionId: instagram.id,
        scope: `connection:${instagram.id}`,
      })
      .where(eq(captures.id, job.id))
      .run()
    ctx.db
      .update(jobs)
      .set({ rateScope: 'threads:public', runAt: new Date(now) })
      .where(eq(jobs.ref, job.id))
      .run()
    return { job, threads: threads.id }
  }

  test('the stuck update reads with the Threads account and ends', async () => {
    const { ctx, seen } = setup()
    const { job, threads } = await oldUpdate(ctx)
    seen.length = 0
    ctx.queue.start()
    await ctx.queue.drain()
    // Both pages, signed in; never as a visitor, never Instagram's cookie.
    expect(
      seen.filter(
        (s) => s.name === 'BarcelonaProfileThreadsTabRefetchableDirectQuery',
      ),
    ).toHaveLength(2)
    expect(seen.every(signedIn)).toBe(true)
    expect(captureOf(ctx, job.id)).toMatchObject({
      providerId: 'threads-session',
      connectionId: threads,
      scope: `connection:${threads}`,
    })
    expect(['downloading', 'complete']).toContain(captureOf(ctx, job.id).state)
    expect(jobOf(ctx, job.id)).toBeUndefined()
    // No new limit: the one recorded for visitors is left to end.
    expect(
      ctx.db
        .select()
        .from(rateLimits)
        .all()
        .map((r) => [r.scope, r.hits]),
    ).toEqual([['threads:public', 1]])
  })

  test('without a Threads account it fails, clearly, at once', async () => {
    const { ctx, seen } = setup()
    const { job, threads } = await oldUpdate(ctx)
    ctx.db
      .delete(accountSelections)
      .where(eq(accountSelections.connectionId, threads))
      .run()
    seen.length = 0
    ctx.queue.start()
    await ctx.queue.drain()
    expect(seen).toEqual([])
    expect(captureOf(ctx, job.id)).toMatchObject({
      state: 'failed',
      error: NEEDED,
    })
    expect(jobOf(ctx, job.id)).toBeUndefined()
  })

  test('saved content of the old sources refreshes with the Threads account', async () => {
    const { ctx } = setup()
    const { id } = await addAccount(ctx, 'threads', {
      credential: threadsCookie,
    })
    ctx.queue.start()
    const first = captureURL(ctx, POST, adminId(ctx.db))
    await ctx.queue.drain()
    for (const providerId of ['threads-web', 'instagram-session']) {
      ctx.db
        .update(library)
        .set({ providerId, connectionId: null })
        .where(eq(library.collectionId, first.collectionId))
        .run()
      const again = submit(ctx, {
        refreshId: first.collectionId,
        userId: adminId(ctx.db),
        key: providerId,
      })
      expect(again).toMatchObject({
        providerId: 'threads-session',
        connectionId: id,
      })
    }
  })
})
