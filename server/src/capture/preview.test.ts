import { Buffer } from 'node:buffer'
import { count, eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  addAccount,
  selectAccount,
  type AccountsContext,
} from '#accounts/accounts.ts'
import {
  assets,
  blobs,
  captures,
  collections,
  collectionStates,
  connections,
  identityRequests,
  jobs,
  library,
  linkPreviews,
  sourceResponses,
} from '#db/schema.ts'
import { writeJobControl } from '#jobs/control.ts'
import { PermanentError, SnoozeError, type Job } from '#jobs/queue.ts'
import { rateLimitedKey, type Platform } from '#platforms/platform.ts'
import { Visibility, type FetchRequest } from '#platforms/protocol.ts'
import { status } from '#platforms/rpc.ts'
import { testContext } from '#testing/context.ts'
import {
  FakeFailure,
  fakePlatform,
  postGraph,
  type FakeFetch,
} from '#testing/fake-platform.ts'
import { addUser } from '#testing/users.ts'
import { adminId } from '#users/users.ts'
import { holdConnection } from './fetch.ts'
import { captureHandlers } from './handlers.ts'
import {
  loadPreview,
  PREVIEW_PAUSED,
  PREVIEW_QUOTA,
  PREVIEW_QUOTA_USED,
  prunePreviews,
  requestPreview,
  runPreview,
} from './preview.ts'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const HOUR = 3600_000
const POST = 'https://fake.test/p/101'

const answer: FakeFetch = (req) => ({
  text: 'A post',
  authorName: 'Author',
  graph: postGraph(req.externalId, { text: 'A post' }),
  resources: [
    {
      url: 'https://media.fake.test/101.jpg',
      kind: 'image',
      immutableKey: 'image:101',
      altText: '',
      sensitive: false,
      purpose: '',
    },
  ],
  sourceResponses: [
    {
      body: Buffer.from('{"raw":true}'),
      contentType: 'application/json',
      sourceUrl: 'https://api.fake.test/101',
      visibility: Visibility.VISIBILITY_PUBLIC,
    },
  ],
})

/**
 * The fake platform with only its account provider, as Instagram is, which
 * reads with the account from the first request.
 */
function accountOnly(platform: Platform): Platform {
  return {
    ...platform,
    description: {
      ...platform.description,
      providers: platform.description.providers
        .filter((p) => p.id === 'session')
        .map((p) => ({
          ...p,
          capabilities: p.capabilities.filter(
            (c) => c.name !== 'credential.deferred',
          ),
        })),
    },
  }
}

/**
 * The fake platform naming profiles by handle, as X does: `/u/<handle>`
 * is identified to `ids[handle]` before it is fetched.
 */
function byHandle(platform: Platform, ids: Record<string, string>): Platform {
  return {
    ...platform,
    resolve(raw) {
      const target = platform.resolve(raw)
      if (!target.externalId.startsWith('handle:')) return target
      return { ...target, externalId: '', handle: target.externalId.slice(7) }
    },
    identity: {
      providerId: 'session',
      target: (id) => platform.resolve(`https://fake.test/u/${id}`),
      identify: async (handle, _signal, account) => {
        if (account) throw new Error('a preview of X lends no account')
        const id = ids[handle.toLowerCase()]
        if (!id)
          throw new FakeFailure(status.FAILED_PRECONDITION, 'no such account')
        return id
      },
    },
  }
}

function setup(
  options: {
    wrap?: (platform: Platform) => Platform
    now?: () => number
  } = {},
) {
  const fetch = { current: answer }
  const asked: FetchRequest[] = []
  const base = fakePlatform({
    current: (req) => {
      asked.push(req)
      return fetch.current(req)
    },
  })
  const created = testContext({
    platforms: [options.wrap ? options.wrap(base) : base],
    handlers: captureHandlers,
    now: options.now,
  })
  ctx = created
  return { ctx: created, fetch, asked }
}

const rows = (c: AccountsContext, table: SQLiteTable) =>
  c.db.select({ n: count() }).from(table).get()!.n

async function preview(
  c: AccountsContext,
  url = POST,
  who: { userId?: string; admin?: boolean } = {},
) {
  const row = requestPreview(c, {
    url,
    userId: who.userId ?? adminId(c.db),
    admin: who.admin ?? true,
  })
  c.queue.start()
  await c.queue.drain()
  return loadPreview(c.db, row.id)!
}

const job = (ref: string): Job => ({
  id: 1,
  type: 'preview',
  ref,
  attempt: 1,
  maxAttempts: 1,
  signal: new AbortController().signal,
})

describe('link previews', () => {
  test('a preview keeps what the platform returned and saves nothing of the library', async () => {
    const { ctx } = setup()
    const row = await preview(ctx)
    expect(row).toMatchObject({
      state: 'done',
      url: POST,
      input: POST,
      identity: 'fake|post||101',
      providerId: 'public',
      connectionId: null,
      error: null,
      payload: { text: 'A post', author_name: 'Author' },
      resources: [{ url: 'https://media.fake.test/101.jpg', kind: 'image' }],
    })
    expect(row.fetchedAt).toBeInstanceOf(Date)
    for (const table of [
      collections,
      library,
      captures,
      assets,
      blobs,
      sourceResponses,
      collectionStates,
      identityRequests,
    ])
      expect(rows(ctx, table)).toBe(0)
    expect(rows(ctx, jobs)).toBe(0)
  })

  test('the same target is fetched once a day, whatever link names it; a failed one is asked again', async () => {
    let clock = Date.parse('2026-12-01T00:00:00Z')
    const { ctx, asked, fetch } = setup({ now: () => clock })
    const first = await preview(ctx)
    const again = await preview(ctx, 'https://fake.test/p/101?ref=share')
    expect(again.id).toBe(first.id)
    expect(asked).toHaveLength(1)
    clock += 24 * HOUR + 1
    const later = await preview(ctx)
    expect(later.id).not.toBe(first.id)
    expect(asked).toHaveLength(2)

    fetch.current = () => {
      throw new FakeFailure(status.NOT_FOUND, '动态不存在')
    }
    const failed = await preview(ctx, 'https://fake.test/p/102')
    expect(failed).toMatchObject({ state: 'failed', error: '动态不存在' })
    fetch.current = answer
    const retried = await preview(ctx, 'https://fake.test/p/102')
    expect(retried).toMatchObject({ state: 'done' })
    expect(retried.id).not.toBe(failed.id)
  })

  test('a rate limit fails the preview at once instead of waiting for its end', async () => {
    const { ctx, fetch } = setup()
    fetch.current = () => {
      throw new FakeFailure(status.RESOURCE_EXHAUSTED, 'slow down', {
        [rateLimitedKey]: '1',
        'retry-after': '600',
      })
    }
    const row = await preview(ctx)
    expect(row).toMatchObject({
      state: 'failed',
      error: '来源平台限流，请稍后再试。',
    })
    // Nothing left waiting for the limit's end.
    expect(rows(ctx, jobs)).toBe(0)
  })

  test('a platform with a public source is previewed through it alone, whatever account is selected', async () => {
    const { ctx, asked } = setup()
    const { id } = await addAccount(ctx, 'fake', {
      credential: new TextEncoder().encode('secret'),
    })
    selectAccount(ctx, 'fake', id)
    const row = await preview(ctx)
    expect(row).toMatchObject({ providerId: 'public', connectionId: null })
    expect(asked[0]).toMatchObject({
      providerId: 'public',
      connectionId: '',
      accessScope: 'public',
      automatic: true,
    })
    expect(asked[0]!.credential).toBeUndefined()
    expect(asked[0]!.credentialDeferred).toBeFalsy()
  })

  test('a platform without one goes through the account the admin selected', async () => {
    const { ctx, asked } = setup({ wrap: accountOnly })
    expect(() =>
      requestPreview(ctx, { url: POST, userId: null, admin: true }),
    ).toThrow('需要先在采集账号中添加 Fake 账号')
    const { id } = await addAccount(ctx, 'fake', {
      credential: new TextEncoder().encode('secret'),
    })
    // Another user's own account is not the admin's choice.
    const friend = addUser(ctx.db)
    const own = await addAccount(
      ctx,
      'fake',
      { credential: new TextEncoder().encode('theirs') },
      { userId: friend, scope: 'personal' },
    )
    selectAccount(ctx, 'fake', own.id, friend)
    const row = await preview(ctx, POST, { userId: friend, admin: false })
    expect(row).toMatchObject({
      state: 'done',
      providerId: 'session',
      connectionId: id,
      userId: friend,
      counted: true,
    })
    expect(asked[0]).toMatchObject({
      connectionId: id,
      accessScope: `connection:${id}`,
      automatic: true,
    })
    expect(Buffer.from(asked[0]!.credential!.data).toString()).toBe('secret')
  })

  test('an account previews at most so many links an hour for others than the admin', async () => {
    let clock = Date.parse('2026-12-01T00:00:00Z')
    const { ctx } = setup({ wrap: accountOnly, now: () => clock })
    await addAccount(ctx, 'fake', {
      credential: new TextEncoder().encode('secret'),
    })
    const friend = addUser(ctx.db)
    const ask = (n: number, admin: boolean) =>
      requestPreview(ctx, {
        url: `https://fake.test/p/${n}`,
        userId: admin ? adminId(ctx.db) : friend,
        admin,
      })
    for (let n = 0; n < PREVIEW_QUOTA; n++) ask(n, false)
    expect(() => ask(1000, false)).toThrow(PREVIEW_QUOTA_USED)
    // The admin's own are neither limited nor counted.
    for (let n = 2000; n < 2005; n++) ask(n, true)
    // A link previewed already is no new fetch.
    expect(ask(0, false).identity).toBe('fake|post||0')
    clock += HOUR + 1
    expect(ask(1000, false).state).toBe('queued')
  })

  test('nothing is previewed while all background work is paused', () => {
    const { ctx } = setup()
    writeJobControl(ctx.db, { paused: true, types: [] })
    expect(() =>
      requestPreview(ctx, { url: POST, userId: null, admin: true }),
    ).toThrow(PREVIEW_PAUSED)
    expect(rows(ctx, linkPreviews)).toBe(0)
  })

  test('an account busy with a capture is waited for a few seconds, then the preview fails', async () => {
    let clock = Date.parse('2026-12-01T00:00:00Z')
    const { ctx, asked } = setup({ wrap: accountOnly, now: () => clock })
    const { id } = await addAccount(ctx, 'fake', {
      credential: new TextEncoder().encode('secret'),
    })
    const row = requestPreview(ctx, { url: POST, userId: null, admin: true })
    const release = holdConnection(id)
    try {
      await expect(runPreview(ctx, job(row.id))).rejects.toBeInstanceOf(
        SnoozeError,
      )
      clock += 5000
      await expect(runPreview(ctx, job(row.id))).rejects.toThrow(
        new PermanentError('采集账号正忙，请稍后再试。'),
      )
    } finally {
      release()
    }
    expect(asked).toHaveLength(0)
  })

  test('a session the platform rejects is marked for signing in again', async () => {
    const { ctx, fetch } = setup({ wrap: accountOnly })
    const { id } = await addAccount(ctx, 'fake', {
      credential: new TextEncoder().encode('secret'),
    })
    fetch.current = () => {
      throw new FakeFailure(status.UNAUTHENTICATED, '登录已失效')
    }
    expect(await preview(ctx)).toMatchObject({
      state: 'failed',
      error: '登录已失效',
    })
    expect(
      ctx.db.select().from(connections).where(eq(connections.id, id)).get(),
    ).toMatchObject({ state: 'reauth_required' })
    expect(rows(ctx, collectionStates)).toBe(0)
  })

  test('an account named by its handle is identified first, without a request saved or an account lent', async () => {
    const { ctx, asked } = setup({
      wrap: (p) => byHandle(p, { someone: '42' }),
    })
    // Selected for captures, never lent to a preview of such a platform.
    const { id } = await addAccount(ctx, 'fake', {
      credential: new TextEncoder().encode('secret'),
    })
    selectAccount(ctx, 'fake', id)
    const row = await preview(ctx, 'https://fake.test/u/Someone')
    expect(row).toMatchObject({
      state: 'done',
      identity: 'fake|profile||@someone',
    })
    expect(asked[0]).toMatchObject({ externalId: '42', automatic: true })
    expect(rows(ctx, identityRequests)).toBe(0)
    const missing = await preview(ctx, 'https://fake.test/u/nobody')
    expect(missing).toMatchObject({ state: 'failed', error: 'no such account' })
  })

  test('maintenance drops what previews fetched after two days and the rows after a month', async () => {
    let clock = Date.parse('2026-12-01T00:00:00Z')
    const { ctx } = setup({ now: () => clock })
    const row = await preview(ctx)
    clock += 47 * HOUR
    prunePreviews(ctx)
    expect(loadPreview(ctx.db, row.id)!.payload).not.toBeNull()
    clock += 2 * HOUR
    prunePreviews(ctx)
    expect(loadPreview(ctx.db, row.id)).toMatchObject({
      payload: null,
      resources: null,
      url: POST,
    })
    clock += 29 * 24 * HOUR
    expect(prunePreviews(ctx)).toBe(1)
    expect(loadPreview(ctx.db, row.id)).toBeUndefined()
  })
})
