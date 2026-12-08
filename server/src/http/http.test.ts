import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, test } from 'vitest'
import { telegramLogins } from '#accounts/telegram-login.ts'
import { captureHandlers } from '#capture/handlers.ts'
import { accountCredentials, xArticlePosts } from '#db/schema.ts'
import { watchLitestream, type LitestreamWatch } from '#litestream.ts'
import { status } from '#platforms/rpc.ts'
import { createTelegramPlatform } from '#platforms/telegram/index.ts'
import { FakeTelegram } from '#platforms/telegram/test-fixtures.ts'
import { setTelegramApp, telegramApp } from '#settings.ts'
import { PreviewChats } from '#telegram/preview-chats.ts'
import {
  chatMemberChanged,
  storageChat,
  StorageChatError,
} from '#telegram/storage-chat.ts'
import { testContext } from '#testing/context.ts'
import {
  FakeFailure,
  fakePlatform,
  fakeProfile,
  postGraph,
} from '#testing/fake-platform.ts'
import { tokenSecret } from '#testing/tokens.ts'
import { addUser } from '#testing/users.ts'
import { adminId } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { createSession } from './sessions.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Platform } from '#platforms/platform.ts'
import type { BotLink } from '#telegram/links.ts'
import type { ChatMemberUpdated } from 'grammy/types'

const BOT = '123:secret-token'
const OWNER = '42'
const WEB = 'https://midden.test/'

const NO_LITESTREAM = {
  enabled: false,
  last_heartbeat_at: null,
  stale: false,
  stale_after_minutes: null,
}

let ctx: AccountsContext | undefined
let watch: LitestreamWatch | undefined
afterEach(async () => {
  watch?.close()
  watch = undefined
  await ctx?.queue.stop()
  ctx = undefined
})

/** What the fake platform's account check says, when it says no. */
let refusal: FakeFailure | undefined
afterEach(() => {
  refusal = undefined
})
const checkFake: Platform['checkConnection'] = (_provider, credential) =>
  refusal
    ? Promise.reject(refusal)
    : Promise.resolve({
        accountId: Buffer.from(credential?.data ?? []).toString(),
        username: 'fake',
      })

function setup({
  dev = false,
  litestream,
  telegram,
  bot,
}: {
  dev?: boolean
  litestream?: boolean
  /** Telegram alone, signed in to through this. */
  telegram?: FakeTelegram
  bot?: BotLink
} = {}) {
  ctx = testContext({
    platforms: [
      telegram
        ? createTelegramPlatform({ connector: telegram })
        : {
            ...fakePlatform({
              current: (req) =>
                req.kind === 'profile'
                  ? fakeProfile(req.externalId)
                  : { text: 'post', graph: postGraph(req.externalId, {}) },
            }),
            checkConnection: checkFake,
          },
    ],
    handlers: captureHandlers,
  })
  ctx.queue.start()
  watch = litestream
    ? watchLitestream({
        db: ctx.db,
        host: '127.0.0.1',
        port: 0,
        logger: ctx.logger,
        notify: () => {},
      })
    : undefined
  const app = createApi({
    ctx,
    telegram: { token: BOT, owner: OWNER },
    webAppUrl: WEB,
    dev,
    litestream: watch,
    bot,
    ...(telegram ? { accountLogins: telegramLogins(ctx, telegram) } : {}),
  })
  // The owner in the web app, signed in: what most of the API is for.
  const session = createSession(ctx.db, adminId(ctx.db))
  const call = (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        Cookie: `${SESSION_COOKIE}=${session}`,
        Origin: new URL(WEB).origin,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    })
  /** The same with an API token instead of the session. */
  const withToken =
    (permission: 'ro' | 'rw') =>
    (path: string, init: RequestInit = {}) => {
      const token = tokenSecret(ctx!.db, permission)
      return app.request(path, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...init.headers,
        },
      })
    }
  return { ctx, app, call, watch, withToken }
}

function initData(user: number, authDate = Math.floor(Date.now() / 1000)) {
  const fields: Record<string, string> = {
    auth_date: String(authDate),
    query_id: 'q',
    user: JSON.stringify({ id: user, first_name: 'Me' }),
  }
  const check = Object.keys(fields)
    .toSorted()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(BOT).digest()
  const hash = createHmac('sha256', secret).update(check).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

describe('api', () => {
  test('requires a token or session', async () => {
    const { app } = setup()
    expect((await app.request('/captures')).status).toBe(401)
    expect(
      (
        await app.request('/captures', {
          headers: { Authorization: 'Bearer nope' },
        })
      ).status,
    ).toBe(401)
  })

  test('answers the web app’s origins with CORS, preflights before login', async () => {
    const { app, call } = setup()
    const web = new URL(WEB).origin
    const preflight = (origin: string) =>
      app.request('/captures', {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      })
    // No cookie and no token: a preflight never reaches the login check.
    const allowed = await preflight(web)
    expect(allowed.status).toBe(204)
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(web)
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true')
    expect(allowed.headers.get('Access-Control-Max-Age')).toBe('7200')
    expect(allowed.headers.get('Access-Control-Allow-Methods')).toContain(
      'DELETE',
    )
    // Another origin: no CORS headers at all, and no preflight answer.
    const elsewhere = await preflight('https://elsewhere.test')
    expect(elsewhere.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(elsewhere.headers.get('Access-Control-Allow-Credentials')).toBeNull()
    expect(elsewhere.headers.get('Vary')).toContain('Origin')
    const stranger = await app.request('/captures', {
      headers: { Origin: 'https://elsewhere.test' },
    })
    expect(stranger.headers.get('Access-Control-Allow-Credentials')).toBeNull()

    // Answers and errors alike, so the web app can read either.
    const read = await call('/captures')
    expect(read.status).toBe(200)
    expect(read.headers.get('Access-Control-Allow-Origin')).toBe(web)
    expect(read.headers.get('Vary')).toContain('Origin')
    const refused = await app.request('/captures', { headers: { Origin: web } })
    expect(refused.status).toBe(401)
    expect(refused.headers.get('Access-Control-Allow-Origin')).toBe(web)
    expect(refused.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })

  test('submits, lists and tracks captures', async () => {
    const { ctx, call } = setup()
    const submitted = await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://fake.test/p/1' }),
    })
    expect(submitted.status).toBe(200)
    const job = (await submitted.json()) as {
      id: string
      state: string
      record_id: string
    }
    expect(job.state).toBe('queued')
    await ctx.queue.drain()
    expect(await (await call(`/jobs/${job.id}`)).json()).toMatchObject({
      id: job.id,
      state: 'complete',
    })
    const records = (await (await call('/captures')).json()) as {
      items: { id: string }[]
    }
    expect(records.items).toHaveLength(1)
    expect(records.items[0]!.id).toBe(job.record_id)
    expect(
      await (await call(`/captures/${records.items[0]!.id}`)).json(),
    ).toMatchObject({
      job_id: job.id,
      state: 'complete',
      warnings: [],
      media_items: [],
    })
    expect(await (await call('/library')).json()).toMatchObject({
      collections: 1,
    })
    const { collection_id: collectionId } = (await (
      await call(`/jobs/${job.id}`)
    ).json()) as { collection_id: string }
    expect(
      await (await call(`/collections/${collectionId}/availability`)).json(),
    ).toEqual({ available: true })
    // An update is a record of its own, opened by the id it answers with.
    const update = (await (
      await call('/updates', {
        method: 'POST',
        body: JSON.stringify({
          target: { target: 'collection', id: collectionId },
        }),
      })
    ).json()) as { id: string }
    expect(update.id).not.toBe(job.record_id)
    await ctx.queue.drain()
    // Its record says what it ran with: the defaults, none given.
    expect(await (await call(`/captures/${update.id}`)).json()).toMatchObject({
      id: update.id,
      update: { target: 'collection', posts: 1, profiles: 0, older: false },
      options: {
        posts: 'latest',
        count: 100,
        capture_references: true,
        relations: false,
      },
      done: true,
    })
    expect(
      await (await call(`/collections/${collectionId}/update`)).json(),
    ).toEqual({ record: { id: update.id, done: true }, older: false })
    // Only a profile's timeline the post cap stopped reads on.
    const more = await call(`/updates/${update.id}/continue`, {
      method: 'POST',
      body: JSON.stringify({ collection_id: collectionId }),
    })
    expect(more.status).toBe(404)

    // Several at once, counted first.
    const remove = (body: object) =>
      call('/collections/delete', {
        method: 'POST',
        body: JSON.stringify(body),
      })
    const counts = {
      profiles: 0,
      posts: 1,
      related: 0,
      kept: { listed: 0, saved: 0, annotated: 0, quoted: 0 },
    }
    const dry = await call('/collections/delete/preview', {
      method: 'POST',
      body: JSON.stringify({ ids: [collectionId], with_posts: true }),
    })
    expect(await dry.json()).toEqual(counts)
    expect((await remove({ ids: [] })).status).toBe(400)
    expect(
      await (await remove({ ids: [collectionId], with_posts: true })).json(),
    ).toEqual(counts)
    expect((await remove({ ids: [collectionId] })).status).toBe(404)
  })

  test('maps errors to the statuses and texts the web app knows', async () => {
    const { call } = setup()
    const bad = await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.com/x' }),
    })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: '不支持的链接' })
    const missing = await call('/captures/nope')
    expect(missing.status).toBe(404)
    const invalid = await call('/captures', {
      method: 'POST',
      body: '{"url":1}',
    })
    expect(invalid.status).toBe(400)
    // Both ways to start a capture take the same options, checked alike.
    for (const options of [
      { posts: 'all' },
      { count: 0 },
      { since_days: 3 },
      { posts: 'until_existing', count: 5 },
      { max_posts: 5 },
    ]) {
      const link = await call('/captures', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://fake.test/u/1', options }),
      })
      expect(link.status).toBe(400)
      const update = await call('/updates', {
        method: 'POST',
        body: JSON.stringify({
          target: { target: 'many', ids: [] },
          options,
        }),
      })
      expect(update.status).toBe(400)
    }
  })

  test('only the owner logs in, and sessions write only from the web app', async () => {
    const { app } = setup()
    const login = (data: string, origin = new URL(WEB).origin) =>
      app.request('/auth/telegram', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ init_data: data }),
      })
    expect((await login(initData(7))).status).toBe(403)
    expect((await login(initData(42), 'https://evil.test')).status).toBe(403)
    expect((await login(initData(42, 1000))).status).toBe(401)
    const ok = await login(initData(42))
    expect(ok.status).toBe(200)
    const cookie = ok.headers.get('set-cookie')!.split(';', 1)[0]!
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true)
    expect(
      (await app.request('/session', { headers: { Cookie: cookie } })).status,
    ).toBe(200)
    const write = (origin?: string) =>
      app.request('/captures', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          ...(origin ? { Origin: origin } : {}),
        },
        body: JSON.stringify({ url: 'https://fake.test/p/1' }),
      })
    expect((await write()).status).toBe(403)
    expect((await write(new URL(WEB).origin)).status).toBe(200)
    await app.request('/session', {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: new URL(WEB).origin },
    })
    expect(
      (await app.request('/session', { headers: { Cookie: cookie } })).status,
    ).toBe(401)
  })

  test('accounts can be added, selected and removed', async () => {
    const { call } = setup()
    const added = await call('/accounts', {
      method: 'POST',
      body: JSON.stringify({ platform: 'fake', credential: 'alice' }),
    })
    const account = (await added.json()) as { id: string }
    expect(account).toMatchObject({
      name: '采集账号',
      username: 'fake',
      state: 'ready',
      platform: 'fake',
      selected: true,
    })
    const { id } = account
    expect(await (await call('/accounts')).json()).toMatchObject({
      platforms: [
        { id: 'fake', public: true, can_add: true, selected_account_id: id },
      ],
      accounts: [{ id, name: '采集账号', state: 'ready', selected: true }],
    })
    expect((await call(`/accounts/${id}`, { method: 'DELETE' })).status).toBe(
      204,
    )
    expect(await (await call('/accounts')).json()).toMatchObject({
      accounts: [],
    })
  })

  test('an account the platform cannot verify is a client error that says why', async () => {
    const { call } = setup()
    const add = () =>
      call('/accounts', {
        method: 'POST',
        body: JSON.stringify({ platform: 'fake', credential: 'alice' }),
      })
    // The credential refused, or the platform unable to tell.
    for (const [failure, code] of [
      [new FakeFailure(status.UNAUTHENTICATED, 'Fake 登录已失效'), 400],
      [new FakeFailure(status.UNAVAILABLE, 'Fake 返回的数据无效'), 422],
    ] as const) {
      refusal = failure
      const response = await add()
      expect(response.status).toBe(code)
      expect(await response.json()).toEqual({
        error: `账号验证失败：${failure.message}`,
      })
    }
    // Checked again later, the same.
    refusal = undefined
    const { id } = (await (await add()).json()) as { id: string }
    refusal = new FakeFailure(status.DEADLINE_EXCEEDED, 'Fake 请求超时')
    const check = await call(`/accounts/${id}/check`, { method: 'POST' })
    expect(check.status).toBe(422)
    expect(await check.json()).toEqual({ error: '账号验证失败：Fake 请求超时' })
  })

  test('signs a Telegram account in by QR code, with its password', async () => {
    const telegram = new FakeTelegram()
    telegram.login_ = { password: 'correct horse', hint: 'a horse' }
    const { call } = setup({ telegram })
    const post = (path: string, body: unknown) =>
      call(path, { method: 'POST', body: JSON.stringify(body) })
    // Nothing to sign in as, to begin with.
    const unset = await post('/account-logins', { platform: 'telegram' })
    expect(unset.status).toBe(400)
    expect(await unset.json()).toEqual({
      error:
        '还没有配置 Telegram 应用：请在「设置 → Telegram」填写 api_id 与 api_hash',
    })
    setTelegramApp(ctx!.db, { apiId: 123456, apiHash: 'a'.repeat(32) })
    expect(await (await call('/accounts')).json()).toMatchObject({
      platforms: [{ id: 'telegram', can_add: false, login: 'qr' }],
    })

    const started = (await (
      await post('/account-logins', {
        platform: 'telegram',
        scope: 'personal',
      })
    ).json()) as { id: string }
    const poll = async (...states: string[]) => {
      for (let i = 0; i < 200; i++) {
        const view = (await (
          await call(`/account-logins/${started.id}`)
        ).json()) as { state: string; account_id?: string }
        if (states.includes(view.state)) return view
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      throw new Error(`never ${states.join('/')}`)
    }
    expect(await poll('password')).toEqual({
      id: started.id,
      state: 'password',
      password_hint: 'a horse',
    })
    expect(
      (await post(`/account-logins/${started.id}/password`, { password: '' }))
        .status,
    ).toBe(400)
    await post(`/account-logins/${started.id}/password`, {
      password: 'correct horse',
    })
    const done = await poll('done')
    expect(await (await call('/accounts')).json()).toMatchObject({
      platforms: [{ id: 'telegram', selected_account_id: done.account_id }],
      accounts: [
        {
          id: done.account_id,
          name: 'Orla Fixture',
          username: 'orla_fixture',
          state: 'ready',
          platform: 'telegram',
          scope: 'personal',
          selected: true,
        },
      ],
    })
    // The session is sealed like any credential: not readable at rest.
    const [credential] = ctx!.db.select().from(accountCredentials).all()
    expect(credential!.ciphertext.toString('latin1')).not.toContain(
      'fixture-session',
    )
    expect(
      (await call(`/account-logins/${started.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(204)
    expect((await call(`/account-logins/${started.id}`)).status).toBe(404)
  })

  test('keeps the Telegram application the admin enters, part by part', async () => {
    const { call } = setup()
    const put = (body: unknown) =>
      call('/instance/telegram-app', {
        method: 'PUT',
        body: JSON.stringify(body),
      })
    const empty = { api_id: null, api_hash: null }
    expect(await (await call('/instance')).json()).toMatchObject({
      telegram_app: empty,
    })
    expect(telegramApp(ctx!.db)).toBeUndefined()
    // Made-up values, shaped like real ones.
    const hash = '0123456789abcdef0123456789ABCDEF'
    expect(await (await put({ api_id: 123456 })).json()).toEqual({
      api_id: 123456,
      api_hash: null,
    })
    expect(telegramApp(ctx!.db)).toBeUndefined()
    expect(await (await put({ api_hash: hash })).json()).toEqual({
      api_id: 123456,
      api_hash: hash.toLowerCase(),
    })
    expect(telegramApp(ctx!.db)).toEqual({
      apiId: 123456,
      apiHash: hash.toLowerCase(),
    })
    for (const body of [
      { api_id: 0 },
      { api_id: 1.5 },
      { api_hash: 'short' },
      { api_id: '123456' },
    ])
      expect((await put(body)).status).toBe(400)
    expect(await (await put({ api_id: null })).json()).toEqual({
      api_id: null,
      api_hash: hash.toLowerCase(),
    })
    expect(telegramApp(ctx!.db)).toBeUndefined()
  })

  test('the storage chat for inline media is saved once the bot can post there', async () => {
    let running = true
    const checked: string[] = []
    const chat = {
      id: '-1001234567890',
      type: 'channel' as const,
      title: '存图',
    }
    const { call } = setup({
      bot: {
        username: () => 'MiddenBot',
        accountChanged: () => {},
        checkStorageChat: (input) => {
          if (!running) return
          checked.push(input)
          if (input === '@nope')
            return Promise.reject(new StorageChatError('机器人不在这里'))
          if (input === '@down') return Promise.reject(new Error('timeout'))
          return Promise.resolve(chat)
        },
      },
    })
    // A group the admin made the bot an administrator of, to choose from;
    // the bot's id is the token's first part.
    const self = { id: 123, is_bot: true, first_name: 'B' }
    chatMemberChanged(ctx!.db, '123', OWNER, {
      chat: { id: -55, type: 'supergroup', title: '备份群' },
      from: { id: Number(OWNER), is_bot: false, first_name: 'K' },
      date: 0,
      old_chat_member: { status: 'left', user: self },
      new_chat_member: { status: 'administrator', user: self },
    } as ChatMemberUpdated)
    const chats = [
      { id: '-55', type: 'supergroup', title: '备份群', can_post: true },
    ]
    const put = (value: string | null) =>
      call('/instance/telegram-storage', {
        method: 'PUT',
        body: JSON.stringify({ chat: value }),
      })
    expect(await (await call('/instance')).json()).toMatchObject({
      telegram_storage: { chat: null, chats },
    })
    const saved = await put('https://t.me/c/1234567890/3')
    expect(await saved.json()).toEqual({ chat, chats })
    expect(checked).toEqual(['https://t.me/c/1234567890/3'])
    expect(storageChat(ctx!.db)).toEqual(chat)
    // Refused, or Telegram unreachable: what was saved stays.
    const refused = await put('@nope')
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: '机器人不在这里' })
    expect((await put('@down')).status).toBe(502)
    running = false
    expect((await put('@store')).status).toBe(503)
    expect(storageChat(ctx!.db)).toEqual(chat)
    // Off.
    expect(await (await put(null)).json()).toMatchObject({ chat: null })
    expect(storageChat(ctx!.db)).toBeUndefined()
    expect((await put('x'.repeat(300))).status).toBe(400)
  })

  test('lists the preview groups and removes one, off for the bot at once', async () => {
    const { call } = setup()
    // The bot's own, in the same process: it reads the list once.
    const bot = new PreviewChats(ctx!.db)
    bot.turnOn({ id: -11, title: '读书会' }, false, new Date(1000))
    bot.turnOn(
      { id: -22, title: '旅行', username: 'trips' },
      true,
      new Date(2000),
    )
    expect(bot.has('-11')).toBe(true)
    const listed = await (await call('/instance/telegram-previews')).json()
    expect(listed).toEqual([
      {
        id: '-11',
        title: '读书会',
        username: null,
        problem: null,
        added_at: new Date(1000).toISOString(),
      },
      {
        id: '-22',
        title: '旅行',
        username: 'trips',
        problem: expect.stringContaining('Bot 看不到成员的消息'),
        added_at: new Date(2000).toISOString(),
      },
    ])
    const removed = await call('/instance/telegram-previews/-11', {
      method: 'DELETE',
    })
    const left = (await removed.json()) as { id: string }[]
    expect(left.map((c) => c.id)).toEqual(['-22'])
    expect(bot.has('-11')).toBe(false)
    // Gone already: the list as it is.
    expect(
      (await call('/instance/telegram-previews/-11', { method: 'DELETE' }))
        .status,
    ).toBe(200)
  })

  test('shows Litestream and edits its heartbeat timeout only when configured', async () => {
    const put = (call: ReturnType<typeof setup>['call'], body: unknown) =>
      call('/instance/litestream', {
        method: 'PUT',
        body: JSON.stringify(body),
      })
    const without = setup()
    expect((await put(without.call, { stale_after_minutes: 5 })).status).toBe(
      404,
    )
    await ctx!.queue.stop()

    const { call, watch } = setup({ litestream: true })
    expect(await (await call('/instance')).json()).toMatchObject({
      litestream: {
        enabled: true,
        last_heartbeat_at: null,
        stale: false,
        stale_after_minutes: 20,
      },
    })
    watch!.beat()
    const saved = await put(call, { stale_after_minutes: 7 })
    expect(await saved.json()).toMatchObject({
      enabled: true,
      last_heartbeat_at: expect.any(String),
      stale: false,
      stale_after_minutes: 7,
    })
    expect(watch!.status().stale_after_minutes).toBe(7)
    for (const bad of [0, 1.5, 1441, '5', null, undefined])
      expect((await put(call, { stale_after_minutes: bad })).status).toBe(400)
    expect(watch!.status().stale_after_minutes).toBe(7)
  })

  test('deletes everything only in development mode', async () => {
    const save = async (call: ReturnType<typeof setup>['call']) => {
      await call('/captures', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://fake.test/p/1' }),
      })
      await ctx!.queue.drain()
    }
    const clear = (call: ReturnType<typeof setup>['call']) =>
      call('/library/delete-all', {
        method: 'POST',
        body: JSON.stringify({ confirm: 'delete all' }),
      })
    const production = setup()
    await save(production.call)
    expect(await (await production.call('/instance')).json()).toEqual({
      dev: false,
      bot: 'off',
      litestream: NO_LITESTREAM,
      telegram_app: { api_id: null, api_hash: null },
      telegram_storage: { chat: null, chats: [] },
    })
    const refused = await clear(production.call)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: '只在开发模式中可用' })
    expect(await (await production.call('/library')).json()).toMatchObject({
      collections: 1,
    })
    await ctx!.queue.stop()

    const dev = setup({ dev: true })
    await save(dev.call)
    expect(await (await dev.call('/instance')).json()).toEqual({
      dev: true,
      bot: 'off',
      litestream: NO_LITESTREAM,
      telegram_app: { api_id: null, api_hash: null },
      telegram_storage: { chat: null, chats: [] },
    })
    expect(await (await clear(dev.call)).json()).toMatchObject({
      collections: 1,
    })
    expect(await (await dev.call('/library')).json()).toMatchObject({
      collections: 0,
    })
  })

  test('reads the library', async () => {
    const { ctx, call } = setup()
    await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://fake.test/p/1' }),
    })
    await ctx.queue.drain()
    const list = (await (await call('/collections')).json()) as {
      items: { id: string; text: string }[]
    }
    expect(list.items).toMatchObject([{ text: 'post' }])
    const id = list.items[0]!.id
    expect(await (await call(`/collections/${id}`)).json()).toMatchObject({
      id,
      graph: { root: 'post' },
    })
    const history = (await (
      await call(`/collections/${id}/history`)
    ).json()) as {
      items: { capture_id: string }[]
    }
    expect(history.items).toHaveLength(1)
    expect(
      (await call(`/collections/${id}/history/${history.items[0]!.capture_id}`))
        .status,
    ).toBe(200)
    for (const limit of ['', '?limit=2', '?limit=1000'])
      expect(
        await (await call(`/collections/${id}/counts${limit}`)).json(),
      ).toMatchObject({ points: expect.any(Array) })
    for (const limit of ['0', '1001', '2.5', 'all'])
      expect(
        (await call(`/collections/${id}/counts?limit=${limit}`)).status,
      ).toBe(400)
    // A post has no profile to change.
    for (const limit of ['', '?limit=1', '?limit=1000'])
      expect(
        await (await call(`/collections/${id}/profile-changes${limit}`)).json(),
      ).toEqual({ items: [] })
    for (const limit of ['0', '1001', 'all'])
      expect(
        (await call(`/collections/${id}/profile-changes?limit=${limit}`))
          .status,
      ).toBe(400)
    // Nor any follows: nothing is said rather than zeros.
    expect(await (await call(`/collections/${id}/follows`)).json()).toEqual({})
    expect(
      await (await call(`/collections/${id}/follow-changes?limit=1`)).json(),
    ).toEqual({ items: [] })
    expect(
      (await call(`/collections/${id}/follow-changes?limit=0`)).status,
    ).toBe(400)
    expect(
      await (
        await call(`/collections/${id}/graph?kinds=mutual,following&limit=5`)
      ).json(),
    ).toMatchObject({ nodes: [], edges: [], total: 0 })
    for (const query of ['kinds=friends', 'limit=0', 'limit=10001'])
      expect((await call(`/collections/${id}/graph?${query}`)).status).toBe(400)
    // Any account, by its key: one never stored is the empty graph.
    expect(
      await (
        await call('/collections/graph?of=fake/fake.profile/1&limit=5')
      ).json(),
    ).toMatchObject({ nodes: [], total: 0 })
    for (const query of ['', 'of=', 'of=fake/fake.post/1', 'of=x&limit=0'])
      expect((await call(`/collections/graph?${query}`)).status).toBe(400)
    // Updating it may ask for the lists, which only a profile has.
    const refreshed = await call('/updates', {
      method: 'POST',
      body: JSON.stringify({
        target: { target: 'collection', id },
        options: { relations: true },
      }),
    })
    expect(refreshed.status).toBe(200)
    expect(
      (
        await call('/updates', {
          method: 'POST',
          body: JSON.stringify({
            target: { target: 'collection', id },
            options: { posts: true },
          }),
        })
      ).status,
    ).toBe(400)
    expect((await call('/collections/authors')).status).toBe(200)
    expect((await call('/collections?sort=nonsense')).status).toBe(400)
    // One author or several: both are a filter, not a malformed query.
    // An author the archive does not have selects nothing.
    for (const authors of [
      'author=x/user/1',
      'author=x/user/1&author=x/user/2',
    ]) {
      const list = await call(`/collections?${authors}`)
      expect(list.status).toBe(200)
      expect(((await list.json()) as { items: unknown[] }).items).toEqual([])
      const count = await call(`/collections/count?${authors}`)
      expect(await count.json()).toEqual({ count: 0, types: {} })
    }
    expect((await call('/collections?tag=a&tag=b')).status).toBe(400)
    // The relations filter and the accounts it can look from.
    expect(
      (await call('/collections?rel_of=x%2Fx.profile%2F1&rel=mutual')).status,
    ).toBe(200)
    expect((await call('/collections?rel=mutual')).status).toBe(400)
    expect(await (await call('/collections/perspectives?q=a')).json()).toEqual({
      items: [],
    })
    expect((await call('/collections/perspectives?cursor=x')).status).toBe(400)
    // Several perspectives at once, and comparing them.
    const two = 'rel_of=x%2Fx.profile%2F1&rel_of=x%2Fx.profile%2F2'
    expect(
      (await call(`/collections?${two}&rel=following&rel_min=1`)).status,
    ).toBe(200)
    expect(
      await (await call(`/collections/compare?${two}&rel=followers`)).json(),
    ).toMatchObject({ items: [], total: 0, combos: [], edges: [] })
    for (const query of [
      '',
      `${two}&rel=mutual`,
      `${two}&rel_min=0`,
      `${two}&only=a`,
      `${two}&limit=0`,
    ])
      expect((await call(`/collections/compare?${query}`)).status).toBe(400)
  })

  test('finds the saved collection a pasted link names, for a user too', async () => {
    const { ctx, app, call } = setup({
      bot: { username: () => 'MiddenBot', accountChanged: () => {} },
    })
    await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://fake.test/p/1' }),
    })
    await ctx.queue.drain()
    const [{ id }] = (
      (await (await call('/collections')).json()) as { items: { id: string }[] }
    ).items as [{ id: string }]
    const session = createSession(ctx.db, addUser(ctx.db))
    const asUser = (path: string) =>
      app.request(path, {
        headers: {
          Cookie: `${SESSION_COOKIE}=${session}`,
          Origin: new URL(WEB).origin,
        },
      })
    const found = async (text: string, ask = call) =>
      (await (
        await ask(`/collections/by-link?q=${encodeURIComponent(text)}`)
      ).json()) as { id: string | null }
    for (const link of [
      'https://fake.test/p/1',
      ` ${WEB}collection/${id} `,
      `https://t.me/MiddenBot?startapp=c_${id}`,
    ]) {
      expect(await found(link)).toEqual({ id })
      // Every user sees the whole pool.
      expect(await found(link, asUser)).toEqual({ id })
    }
    // An article's own link, as the post it is known to be published by.
    ctx.db
      .insert(xArticlePosts)
      .values({ articleId: '900', postId: '1', addedAt: new Date() })
      .run()
    expect(await found('https://fake.test/a/900')).toEqual({ id })
    for (const text of [
      'https://fake.test/p/2',
      'https://fake.test/a/901',
      'https://elsewhere.test/p/1',
      'https://fake.test/p/1 post',
      'post',
      '',
    ])
      expect(await found(text)).toEqual({ id: null })
    expect((await call('/collections/by-link')).status).toBe(200)
  })

  test('an article’s own link is captured as its post', async () => {
    const { ctx, call } = setup()
    ctx.db
      .insert(xArticlePosts)
      .values({ articleId: '900', postId: '5', addedAt: new Date() })
      .run()
    const captured = await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://fake.test/a/900' }),
    })
    expect(captured.status).toBe(200)
    await ctx.queue.drain()
    const { items } = (await (await call('/collections')).json()) as {
      items: { url: string }[]
    }
    expect(items.map((i) => i.url)).toEqual(['https://fake.test/p/5'])
  })

  test('a list of accounts leaves out what only posts have, and says so', async () => {
    const { ctx, call } = setup()
    const send = (method: string, path: string, body: unknown) =>
      call(path, { method, body: JSON.stringify(body) })
    await send('POST', '/captures', { url: 'https://fake.test/p/1' })
    await send('POST', '/captures', { url: 'https://fake.test/u/7' })
    await ctx.queue.drain()
    const json = async (path: string) => (await call(path)).json()
    const accounts = 'entity_type=fake.profile'
    const counted = (await json(`/collections/count?${accounts}`)) as {
      count: number
    }
    expect(counted.count).toBeGreaterThan(0)
    // The list's own parameters: none of them an account can meet.
    const own =
      'author=x%2Fuser%2F1&media_type=image&post_type=quote&sensitive=contains'
    expect(
      ((await json(`/collections?${accounts}&${own}`)) as { items: unknown[] })
        .items,
    ).toHaveLength(counted.count)
    expect(await json(`/collections/count?${accounts}&${own}`)).toEqual({
      ...counted,
      ignored: ['author', 'media', 'post_type', 'sensitive'],
    })
    // The query's terms, wherever they are; has:link is a bio's too.
    const q = encodeURIComponent('-has:video (is:quote OR from:@nobody)')
    expect(await json(`/collections/count?${accounts}&q=${q}`)).toEqual({
      ...counted,
      ignored: ['author', 'media', 'post_type'],
    })
    expect(
      await json(`/collections/count?${accounts}&q=has%3Alink`),
    ).not.toHaveProperty('ignored')
    // Posts keep them all.
    expect(
      await json(`/collections/count?entity_type=fake.post&q=has%3Avideo`),
    ).toEqual({ count: 0, types: {} })
    // Both kinds at once (a folder's tabs): its accounts as their tab
    // lists them, its posts as theirs.
    expect(await json('/collections/count?q=has%3Avideo')).toEqual({
      count: counted.count,
      types: { 'fake.profile': counted.count },
    })
    // A folder's own conditions apply as saved, on its accounts tab too:
    // only what is added to them is left out.
    const saved = (await (
      await send('POST', '/folders', {
        name: '视频',
        filter: `media_type=video&q=${encodeURIComponent('is:quote OR has:image')}`,
      })
    ).json()) as { id: string; filter: string | null; query: string }
    expect(await json('/folders')).toContainEqual(
      expect.objectContaining({ name: '视频', count: 0, types: {} }),
    )
    const address = new URLSearchParams(
      saved.filter ?? `q=${encodeURIComponent(saved.query)}`,
    )
    address.set('from_folder', saved.id)
    const tab = new URLSearchParams(address)
    tab.set('entity_type', 'fake.profile')
    expect(await json(`/collections/count?${tab}`)).toEqual({
      count: 0,
      types: {},
    })
    // Its tabs, both kinds at once, as its own count says.
    expect(await json(`/collections/count?${address}`)).toEqual({
      count: 0,
      types: {},
    })
    // What the owner added on its accounts tab is left out, said so.
    const added = new URLSearchParams(tab)
    added.set('sensitive', 'contains')
    added.set('q', `${added.get('q') ?? ''} -is:repost`.trim())
    expect(await json(`/collections/count?${added}`)).toEqual({
      count: 0,
      types: {},
      ignored: ['post_type', 'sensitive'],
    })
    // A viewer's list starts from the folder whole: the same.
    expect(
      await json(
        `/collections/count?folder=${saved.id}&entity_type=fake.profile&sensitive=contains`,
      ),
    ).toEqual({ count: 0, types: {}, ignored: ['sensitive'] })
    // Without from_folder the same address is anyone's: all of it left out.
    tab.delete('from_folder')
    expect(await json(`/collections/count?${tab}`)).toMatchObject({
      count: counted.count,
      ignored: ['media', 'post_type'],
    })
  })

  test('a list whose conditions exclude each other is empty, and says why', async () => {
    const { ctx, call } = setup()
    await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://fake.test/p/1' }),
    })
    await ctx.queue.drain()
    const json = async (path: string) => (await call(path)).json()
    // The posts tab, as the web asks.
    const q = (query: string) =>
      `entity_type=fake.post&q=${encodeURIComponent(query)}`
    const pair = { terms: ['is:repost', 'is:quote'] }
    expect(await json(`/collections?${q('is:repost is:quote')}`)).toEqual({
      items: [],
      contradiction: pair,
    })
    expect(await json(`/collections/count?${q('is:repost is:quote')}`)).toEqual(
      { count: 0, types: {}, contradiction: pair },
    )
    // Both kinds at once: accounts leave out what only posts have, so
    // their part is no contradiction.
    expect(
      await json(
        `/collections/count?q=${encodeURIComponent('is:repost is:quote')}`,
      ),
    ).not.toHaveProperty('contradiction')
    // With the list's own parameters.
    expect(
      await json(`/collections/count?sensitive=contains&${q('sensitive:no')}`),
    ).toEqual({
      count: 0,
      types: {},
      contradiction: { terms: ['sensitive:yes', 'sensitive:no'] },
    })
    // Alternatives are not a contradiction, nor a branch that is one.
    for (const query of [
      'is:original OR is:quote',
      '(is:repost is:quote) OR is:original',
    ]) {
      const listed = (await json(`/collections?${q(query)}`)) as {
        items: unknown[]
      }
      expect(listed.items).toHaveLength(1)
      expect(listed).not.toHaveProperty('contradiction')
      expect(await json(`/collections/count?${q(query)}`)).toEqual({
        count: 1,
        types: { 'fake.post': 1 },
      })
    }
  })

  test('saves library filters as folders', async () => {
    const { ctx, call } = setup()
    const send = (method: string, path: string, body: unknown) =>
      call(path, { method, body: JSON.stringify(body) })
    await send('POST', '/captures', { url: 'https://fake.test/p/1' })
    await ctx.queue.drain()

    const created = await send('POST', '/folders', {
      name: '动态',
      filter: 'entity_type=fake.post&layout=album',
    })
    expect(created.status).toBe(200)
    const folder = (await created.json()) as { id: string }
    expect(folder).toMatchObject({
      name: '动态',
      // A folder keeps the platform only; its tabs choose the kind.
      filter: 'entity_type=fake.post%2Cfake.profile',
      count: 1,
      created_at: expect.any(String),
      updated_at: expect.any(String),
    })
    await send('POST', '/folders', { name: '空', filter: 'q=nothing' })
    expect(await (await call('/folders')).json()).toMatchObject([
      { id: folder.id, count: 1, types: { 'fake.post': 1 } },
      { name: '空', count: 0, types: {} },
    ])
    // Any filter, saved or not, counts the same way.
    expect(
      await (
        await call('/collections/count?saved_within=7d&layout=album')
      ).json(),
    ).toEqual({ count: 1, types: { 'fake.post': 1 } })
    for (const query of ['sort=nonsense', 'saved_within=0d'])
      expect((await call(`/collections/count?${query}`)).status).toBe(400)
    // The archive as a whole, for the library's sidebar.
    const stats = (await (
      await call('/library/stats?tz=Asia%2FTokyo')
    ).json()) as Record<string, number>
    expect(stats).toMatchObject({
      posts: 1,
      saved_today: 1,
      saved_this_week: 1,
    })
    expect(stats.used_bytes).toBeGreaterThan(0)
    expect((await call('/library/stats?tz=Nowhere%2FCity')).status).toBe(400)

    const renamed = await send('PATCH', `/folders/${folder.id}`, {
      name: '全部动态',
    })
    expect(await renamed.json()).toMatchObject({
      name: '全部动态',
      filter: 'entity_type=fake.post%2Cfake.profile',
    })
    const refiltered = await send('PATCH', `/folders/${folder.id}`, {
      filter: 'q=post&sort=saved',
    })
    expect(await refiltered.json()).toMatchObject({
      name: '全部动态',
      filter: 'q=post&sort=saved',
      count: 1,
    })

    // The list's own rules, and its error text.
    for (const filter of ['sort=nonsense', 'tag=a&tag=b'])
      expect(
        await (await send('POST', '/folders', { name: 'x', filter })).json(),
      ).toEqual({ error: '筛选条件无效' })
    const duplicate = await send('POST', '/folders', {
      name: '空',
      filter: '',
    })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toEqual({ error: '已有同名的收藏夹' })
    const blank = await send('POST', '/folders', { name: ' ', filter: '' })
    expect(blank.status).toBe(400)
    expect(await blank.json()).toEqual({
      error: '收藏夹名称不能为空，最多 64 字',
    })
    for (const body of [{ name: 'x' }, { name: 'x', filter: '', extra: 1 }])
      expect((await send('POST', '/folders', body)).status).toBe(400)

    expect(
      (await call(`/folders/${folder.id}`, { method: 'DELETE' })).status,
    ).toBe(204)
    expect(
      (await call(`/folders/${folder.id}`, { method: 'DELETE' })).status,
    ).toBe(404)
    expect(await (await call('/folders')).json()).toMatchObject([
      { name: '空' },
    ])
  })

  test('watches a profile or a folder (scheduled updates)', async () => {
    const { ctx, call } = setup()
    const send = (method: string, path: string, body?: unknown) =>
      call(path, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    const job = (await (
      await send('POST', '/captures', { url: 'https://fake.test/u/100' })
    ).json()) as { id: string }
    await ctx.queue.drain()
    const { collection_id: profile } = (await (
      await call(`/jobs/${job.id}`)
    ).json()) as { collection_id: string }

    const created = await send('PUT', '/watches', {
      target: 'collection',
      id: profile,
      every: { count: 1, unit: 'day' },
      time_zone: 'Asia/Tokyo',
      // A dropped option an older caller may still send: ignored.
      options: { posts: 'until_existing', relations: true, media_only: true },
    })
    expect(created.status).toBe(200)
    const watch = (await created.json()) as {
      id: string
      options: Record<string, unknown>
    }
    expect(watch).toMatchObject({
      target: 'collection',
      target_id: profile,
      url: 'https://fake.test/u/100',
      every: { count: 1, unit: 'day' },
      time_zone: 'Asia/Tokyo',
      enabled: true,
      options: { posts: 'until_existing', relations: true },
      next_run_at: expect.any(String),
    })
    expect(watch.options).not.toHaveProperty('media_only')
    expect(watch).not.toHaveProperty('last_run')
    expect(
      await (await call(`/watches?target=collection&id=${profile}`)).json(),
    ).toMatchObject({ items: [{ id: watch.id }] })
    expect(
      await (await call(`/watches?target=folder&id=${profile}`)).json(),
    ).toEqual({ items: [] })

    expect(
      await (
        await send('PATCH', `/watches/${watch.id}`, {
          enabled: false,
          every: { count: 2, unit: 'month' },
          options: { posts: 'latest', count: 20 },
        })
      ).json(),
    ).toMatchObject({
      enabled: false,
      every: { count: 2, unit: 'month' },
      time_zone: 'Asia/Tokyo',
      options: { posts: 'latest', count: 20, relations: false },
    })
    // The old fixed choices, an unknown unit, too many, too often, a zone
    // that is none.
    for (const bad of [
      { frequency: 'daily' },
      { every: { count: 1, unit: 'fortnight' } },
      { every: { count: 1001, unit: 'day' } },
      { every: { count: 4, unit: 'minute' } },
      { every: { count: 1, unit: 'day' }, time_zone: 'Mars/Olympus' },
    ]) {
      const refused = await send('PUT', '/watches', {
        target: 'collection',
        id: profile,
        ...bad,
      })
      expect(refused.status).toBe(400)
    }
    expect(
      await (
        await send('PUT', '/watches', {
          target: 'collection',
          id: profile,
          every: { count: 3, unit: 'minute' },
        })
      ).json(),
    ).toEqual({ error: '间隔最短 5 分钟' })
    expect((await send('DELETE', `/watches/${watch.id}`)).status).toBe(204)
    expect((await send('DELETE', `/watches/${watch.id}`)).status).toBe(404)
    expect(await (await call('/watches')).json()).toEqual({ items: [] })
  })

  test('renames, merges and deletes tags', async () => {
    const { ctx, call } = setup()
    const send = (method: string, path: string, body?: unknown) =>
      call(path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    await send('POST', '/captures', { url: 'https://fake.test/p/1' })
    await ctx.queue.drain()
    const { items } = (await (await call('/collections')).json()) as {
      items: { id: string }[]
    }
    const annotated = (await (
      await send('PATCH', `/collections/${items[0]!.id}/annotation`, {
        tag_names: ['甲', '乙'],
      })
    ).json()) as { tags: { id: string; name: string }[] }
    const a = annotated.tags.find((t) => t.name === '甲')!
    const b = annotated.tags.find((t) => t.name === '乙')!

    const renamed = await send('PATCH', `/tags/${a.id}`, { name: '丙' })
    expect(await renamed.json()).toEqual({
      tag: { id: a.id, name: '丙' },
      merged: false,
      moved: 0,
    })
    const merged = await send('PATCH', `/tags/${a.id}`, { name: '乙' })
    expect(await merged.json()).toEqual({
      tag: { id: b.id, name: '乙' },
      merged: true,
      moved: 0,
    })
    const blank = await send('PATCH', `/tags/${b.id}`, { name: ' ' })
    expect(blank.status).toBe(400)
    expect(await blank.json()).toEqual({ error: '标签名不能为空，最多 64 字' })
    expect((await send('PATCH', `/tags/${b.id}`, {})).status).toBe(400)
    expect((await send('DELETE', `/tags/${b.id}`)).status).toBe(204)
    expect((await send('DELETE', `/tags/${b.id}`)).status).toBe(404)
    expect(await (await call('/tags')).json()).toEqual([])
  })

  test('removes media and takes the removal back', async () => {
    const { ctx, call } = setup()
    await call('/captures', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://fake.test/p/1' }),
    })
    await ctx.queue.drain()
    const { items } = (await (await call('/collections')).json()) as {
      items: { id: string }[]
    }
    const post = (path: string, body: unknown) =>
      call(path, { method: 'POST', body: JSON.stringify(body) })
    const ids = items.map((item) => item.id)
    const nothing = { media: 0, freed_bytes: 0, shared: 0 }
    const preview = await post('/media-removals/preview', { ids })
    expect(await preview.json()).toEqual(nothing)
    expect(await (await post('/media-removals', { ids })).json()).toEqual(
      nothing,
    )
    expect((await post('/media-removals', { ids: [] })).status).toBe(400)
    expect(
      (
        await post('/media-removals', {
          collection: ids[0],
          asset: 'missing',
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await post('/media-removals/restore', {
          collection: ids[0],
          asset: 'missing',
        })
      ).status,
    ).toBe(404)
  })

  test('removes a profile’s videos as a job and follows it', async () => {
    const { ctx, call } = setup()
    const capture = (url: string) =>
      call('/captures', { method: 'POST', body: JSON.stringify({ url }) })
    await capture('https://fake.test/u/1')
    await capture('https://fake.test/p/2')
    await ctx.queue.drain()
    const { items } = (await (await call('/collections')).json()) as {
      items: { id: string; url: string }[]
    }
    const profile = items.find((item) => item.url.includes('/u/'))!.id
    const post = items.find((item) => item.url.includes('/p/'))!.id
    const path = (id: string) => `/collections/${id}/video-removal`
    const nothing = {
      posts: 0,
      videos: 0,
      freed_bytes: 0,
      shared: 0,
      kept: { listed: 0, saved: 0, annotated: 0, quoted: 0 },
      elsewhere: 0,
    }
    const preview = await call(`${path(profile)}/preview`, { method: 'POST' })
    expect(await preview.json()).toEqual(nothing)
    // Only of a saved profile.
    for (const id of [post, 'missing']) {
      expect(
        (await call(`${path(id)}/preview`, { method: 'POST' })).status,
      ).toBe(404)
      expect((await call(path(id), { method: 'POST' })).status).toBe(404)
    }
    expect(await (await call(path(profile))).json()).toEqual({})
    const started = await call(path(profile), { method: 'POST' })
    expect(started.status).toBe(202)
    const { id } = (await started.json()) as { id: string }
    await ctx.queue.drain()
    expect(await (await call(path(profile))).json()).toEqual({
      removal: {
        id,
        state: 'complete',
        effect: nothing,
        removed: 0,
        created_at: expect.any(String),
        finished_at: expect.any(String),
      },
    })
  })
})
