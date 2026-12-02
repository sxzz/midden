// Telegram accounts on the web (#users/telegram.ts): the Mini App signs in
// as the admin or a bound viewer; a viewer binds an account with a one-time
// link from Settings, or by accepting an invite in the Mini App.
import { createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  invites,
  telegramBindings,
  telegramBindTokens,
  webSessions,
} from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { addPasskey, addUser } from '#testing/users.ts'
import { BIND_TTL } from '#users/telegram.ts'
import { adminId, revokeUser } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { createSession } from './sessions.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

const BOT = '1:test'
const OWNER = 42
const MAIN = 'https://midden.test'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/** Launch data Telegram signed for this bot, now. */
function initData(
  user: number,
  at: number,
  extra: Record<string, unknown> = {},
) {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(at / 1000)),
    query_id: 'q',
    user: JSON.stringify({ id: user, first_name: 'Ann', ...extra }),
  }
  const check = Object.keys(fields)
    .toSorted()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(BOT).digest()
  const hash = createHmac('sha256', secret).update(check).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

function setup(options: { bot?: boolean } = {}) {
  ctx = testContext()
  let time = Date.now()
  const clock = { now: () => time, advance: (ms: number) => (time += ms) }
  const changed: string[] = []
  const app = createApi({
    ctx,
    telegram: { token: BOT, owner: String(OWNER) },
    webAppUrl: `${MAIN}/`,
    bot: {
      username: () => (options.bot === false ? undefined : 'MiddenBot'),
      accountChanged: (id) => changed.push(id),
    },
    now: clock.now,
  })
  const { db } = ctx
  const admin = adminId(db)
  const viewer = addUser(db, '朋友')
  const cookies = {
    admin: createSession(db, admin),
    viewer: createSession(db, viewer),
  }
  const call = (
    method: string,
    path: string,
    body?: unknown,
    init: { cookie?: string; origin?: string } = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        Origin: init.origin ?? MAIN,
        'Content-Type': 'application/json',
        ...(init.cookie ? { Cookie: `${SESSION_COOKIE}=${init.cookie}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const cookieOf = (response: Response) =>
    /^__Host-midden=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1]
  /** Who a cookie signs in as. */
  const whoami = async (cookie: string | undefined) =>
    (
      (await (await call('GET', '/session', undefined, { cookie })).json()) as {
        user: { id: string; role: string }
      }
    ).user
  /** The Telegram part of a user's login methods. */
  const telegramOf = async (cookie: string) =>
    (
      (await (
        await call('GET', '/login-methods', undefined, { cookie })
      ).json()) as { telegram: Record<string, unknown> }
    ).telegram
  /** A viewer's bind link: its token. */
  async function bindLink(cookie = cookies.viewer) {
    const made = await call('POST', '/login-methods/telegram', undefined, {
      cookie,
    })
    expect(made.status).toBe(200)
    const { url } = (await made.json()) as { url: string }
    expect(url).toMatch(/^https:\/\/t\.me\/MiddenBot\?startapp=b_[A-Z\d]{43}$/i)
    return url.split('b_', 2)[1]!
  }
  const bind = (token: string, account: number, extra = {}) =>
    call('POST', '/auth/telegram/bind', {
      token,
      init_data: initData(account, clock.now(), extra),
    })
  return {
    db,
    clock,
    changed,
    admin,
    viewer,
    cookies,
    call,
    cookieOf,
    whoami,
    telegramOf,
    bindLink,
    bind,
  }
}

describe('the login page’s bot', () => {
  const asked = (s: ReturnType<typeof setup>, origin = MAIN) =>
    s.call('GET', '/auth/telegram', undefined, { origin })

  test('is named to anyone, and nothing else is', async () => {
    const s = setup()
    // Nobody signed in, from any site.
    for (const origin of [MAIN, 'https://evil.test']) {
      const response = await asked(s, origin)
      expect([response.status, await response.json()]).toEqual([
        200,
        { bot: 'MiddenBot' },
      ])
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
    // Another site reads it as anyone may, without credentials.
    const elsewhere = await asked(s, 'https://evil.test')
    expect(elsewhere.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(elsewhere.headers.get('Access-Control-Allow-Credentials')).toBeNull()
  })

  test('is null while the bot is not running', async () => {
    const s = setup({ bot: false })
    expect(await (await asked(s)).json()).toEqual({ bot: null })
  })
})

describe('Mini App sign-in', () => {
  test('the admin by OWNER_TELEGRAM_ID, a user by their bound account, nobody else', async () => {
    const s = setup()
    const login = (account: number, origin = MAIN) =>
      s.call(
        'POST',
        '/auth/telegram',
        { init_data: initData(account, s.clock.now()) },
        { origin },
      )
    const admin = await login(OWNER)
    expect(admin.status).toBe(200)
    expect((await s.whoami(s.cookieOf(admin))).role).toBe('admin')
    const unbound = await login(99)
    expect(unbound.status).toBe(403)
    expect(await unbound.json()).toEqual({ error: '这个Telegram账号未绑定' })
    expect((await login(OWNER, 'https://evil.test')).status).toBe(403)

    expect((await s.bind(await s.bindLink(), 99)).status).toBe(200)
    const viewer = await login(99)
    expect(viewer.status).toBe(200)
    expect(await s.whoami(s.cookieOf(viewer))).toMatchObject({
      id: s.viewer,
      role: 'user',
    })
    expect(
      s.db
        .select({ method: webSessions.method })
        .from(webSessions)
        .where(eq(webSessions.userId, s.viewer))
        .all()
        .map((row) => row.method),
    ).toContain('telegram')
    // Signed in by Telegram as by a passkey: their own folders, not the
    // admin's panel.
    const write = await s.call(
      'POST',
      '/folders',
      { name: 'cats', query: 'cat' },
      { cookie: s.cookieOf(viewer) },
    )
    expect(write.status).toBe(200)
    expect(
      (await s.call('GET', '/users', undefined, { cookie: s.cookieOf(viewer) }))
        .status,
    ).toBe(403)
    // Revoked: their account signs in no more.
    revokeUser(s.db, s.viewer)
    expect((await login(99)).status).toBe(403)
  })

  test('signing in keeps the names Telegram gives', async () => {
    const s = setup()
    await s.bind(await s.bindLink(), 99, { username: 'ann' })
    await s.call('POST', '/auth/telegram', {
      init_data: initData(99, s.clock.now(), {
        first_name: 'Ann',
        last_name: 'Lee',
        username: 'ann_lee',
      }),
    })
    const shown = (await s.telegramOf(s.cookies.viewer)) as { binding: unknown }
    expect(shown.binding).toEqual({
      name: 'Ann Lee',
      username: 'ann_lee',
      created_at: expect.any(String),
    })
  })
})

describe('binding a viewer’s Telegram', () => {
  test('a link of 10 minutes, shown again, used once, signing the Mini App in', async () => {
    const s = setup()
    expect(await s.telegramOf(s.cookies.viewer)).toEqual({
      bot: 'MiddenBot',
      owner: false,
      binding: null,
      pending: null,
    })
    const token = await s.bindLink()
    const pending = (await s.telegramOf(s.cookies.viewer)) as {
      pending: { url: string; expires_at: string }
    }
    expect(pending.pending).toEqual({
      url: `https://t.me/MiddenBot?startapp=b_${token}`,
      expires_at: new Date(s.clock.now() + BIND_TTL).toISOString(),
    })
    // Only its digest and the sealed token are kept.
    const kept = s.db.select().from(telegramBindTokens).all()
    expect(kept).toHaveLength(1)
    expect(JSON.stringify(kept)).not.toContain(token)
    expect(kept[0]!.sealedToken.toString()).not.toContain(token)

    const used = await s.bind(token, 99, { username: 'ann' })
    expect(used.status).toBe(200)
    expect(await s.whoami(s.cookieOf(used))).toMatchObject({ id: s.viewer })
    expect(s.changed).toEqual(['99'])
    const shown = (await s.telegramOf(s.cookies.viewer)) as Record<
      string,
      unknown
    >
    expect(shown).toEqual({
      bot: 'MiddenBot',
      owner: false,
      binding: { name: 'Ann', username: 'ann', created_at: expect.any(String) },
      pending: null,
    })
    // Once only.
    const again = await s.bind(token, 99)
    expect(again.status).toBe(403)
    expect(await again.json()).toEqual({ error: '绑定链接已失效' })
    // Bound: nothing more to bind until unbound.
    expect(
      (
        await s.call('POST', '/login-methods/telegram', undefined, {
          cookie: s.cookies.viewer,
        })
      ).status,
    ).toBe(409)
  })

  test('expires after 10 minutes; a new link ends the last', async () => {
    const s = setup()
    const first = await s.bindLink()
    const second = await s.bindLink()
    expect((await s.bind(first, 99)).status).toBe(403)
    s.clock.advance(BIND_TTL)
    expect((await s.bind(second, 99)).status).toBe(403)
    const pending = (await s.telegramOf(s.cookies.viewer)) as {
      pending: unknown
    }
    expect(pending.pending).toBeNull()
    expect(s.db.select().from(telegramBindings).all()).toEqual([])
  })

  test('refuses the admin’s account and one bound to someone else', async () => {
    const s = setup()
    const admin = await s.bind(await s.bindLink(), OWNER)
    expect(admin.status).toBe(409)
    expect(await admin.json()).toEqual({
      error: '管理员的Telegram账号不能绑定',
    })
    expect((await s.bind(await s.bindLink(), 99)).status).toBe(200)
    const other = addUser(s.db, '另一个')
    const otherCookie = createSession(s.db, other)
    const taken = await s.bind(await s.bindLink(otherCookie), 99)
    expect(taken.status).toBe(409)
    expect(await taken.json()).toEqual({
      error: '这个Telegram账号已绑定其他用户',
    })
    // Still the first viewer's.
    expect(
      s.db
        .select({ user: telegramBindings.userId })
        .from(telegramBindings)
        .all(),
    ).toEqual([{ user: s.viewer }])
    // The admin has nothing to bind.
    const asAdmin = await s.call('POST', '/login-methods/telegram', undefined, {
      cookie: s.cookies.admin,
    })
    expect(asAdmin.status).toBe(409)
    expect(await s.telegramOf(s.cookies.admin)).toEqual({
      bot: 'MiddenBot',
      owner: true,
      binding: null,
      pending: null,
    })
  })

  test('unbinding, revoking and deleting free the account', async () => {
    const s = setup()
    // A passkey too: Telegram alone is their last method, and stays.
    addPasskey(s.db, s.viewer)
    await s.bind(await s.bindLink(), 99)
    const gone = await s.call('DELETE', '/login-methods/telegram', undefined, {
      cookie: s.cookies.viewer,
    })
    expect(gone.status).toBe(204)
    expect(s.db.select().from(telegramBindings).all()).toEqual([])
    expect(s.changed).toEqual(['99', '99'])
    // Revoking the user unbinds them, and says so to the bot.
    await s.bind(await s.bindLink(), 99)
    const revoked = await s.call(
      'POST',
      `/users/${s.viewer}/revoke`,
      undefined,
      { cookie: s.cookies.admin },
    )
    expect(revoked.status).toBe(200)
    expect(s.db.select().from(telegramBindings).all()).toEqual([])
    expect(s.changed.at(-1)).toBe('99')
  })

  test('without a running bot there is nothing to bind', async () => {
    const s = setup({ bot: false })
    expect(await s.telegramOf(s.cookies.viewer)).toEqual({
      bot: null,
      owner: false,
      binding: null,
      pending: null,
    })
    expect(
      (
        await s.call('POST', '/login-methods/telegram', undefined, {
          cookie: s.cookies.viewer,
        })
      ).status,
    ).toBe(404)
  })
})

describe('an invite accepted in Telegram', () => {
  async function invite(s: ReturnType<typeof setup>) {
    const made = await s.call(
      'POST',
      '/invites',
      { label: '小明' },
      { cookie: s.cookies.admin },
    )
    const body = (await made.json()) as {
      url: string
      mini_app_url: string | null
    }
    const token = body.url.split('#', 2)[1]!
    expect(body.mini_app_url).toBe(`https://t.me/MiddenBot?startapp=i_${token}`)
    return token
  }
  const accept = (
    s: ReturnType<typeof setup>,
    token: string,
    account: number,
    origin = MAIN,
  ) =>
    s.call(
      'POST',
      '/auth/invite/telegram',
      {
        token,
        name: '小明',
        init_data: initData(account, s.clock.now()),
      },
      { origin },
    )

  test('makes a viewer bound to the account opening it, signed in by it', async () => {
    const s = setup()
    const token = await invite(s)
    const listed = (await (
      await s.call('GET', '/invites', undefined, { cookie: s.cookies.admin })
    ).json()) as { mini_app_url: string }[]
    expect(listed[0]!.mini_app_url).toBe(
      `https://t.me/MiddenBot?startapp=i_${token}`,
    )
    const accepted = await accept(s, token, 77)
    expect(accepted.status).toBe(200)
    const { user } = (await accepted.json()) as {
      user: { id: string; name: string; role: string }
    }
    expect(user).toMatchObject({ name: '小明', role: 'user' })
    expect(await s.whoami(s.cookieOf(accepted))).toMatchObject({ id: user.id })
    expect(
      s.db
        .select({
          user: telegramBindings.userId,
          id: telegramBindings.telegramId,
        })
        .from(telegramBindings)
        .all(),
    ).toEqual([{ user: user.id, id: '77' }])
    expect(
      s.db
        .select({ method: webSessions.method })
        .from(webSessions)
        .where(eq(webSessions.userId, user.id))
        .all(),
    ).toEqual([{ method: 'telegram' }])
    expect(s.changed).toEqual(['77'])
    // The account now signs in to the Mini App by itself.
    const login = await s.call('POST', '/auth/telegram', {
      init_data: initData(77, s.clock.now()),
    })
    expect(login.status).toBe(200)
    // Used up.
    expect((await accept(s, token, 78)).status).toBe(403)
  })

  test('opened again in the Mini App, the launch data alone says it is theirs', async () => {
    const s = setup()
    const token = await invite(s)
    expect((await accept(s, token, 77)).status).toBe(200)
    // No cookie: Telegram's web view may have lost it.
    const check = (init_data?: string, origin = MAIN) =>
      s.call(
        'POST',
        '/auth/invite/check',
        { token, ...(init_data === undefined ? {} : { init_data }) },
        { origin },
      )
    const mine = await check(initData(77, s.clock.now()))
    expect([mine.status, await mine.json()]).toEqual([200, { joined: true }])
    // Another account, the admin's, none, launch data not signed or old.
    await s.bind(await s.bindLink(), 99)
    for (const data of [
      initData(99, s.clock.now()),
      initData(OWNER, s.clock.now()),
      undefined,
      initData(77, s.clock.now()).replace(/hash=\w{4}/, 'hash=0000'),
      initData(77, s.clock.now() - 10 * 60_000),
    ]) {
      const refused = await check(data)
      expect([refused.status, await refused.json()]).toEqual([
        403,
        { error: '邀请链接已失效' },
      ])
    }
    expect(
      (await check(initData(77, s.clock.now()), 'https://evil.test')).status,
    ).toBe(403)
    // Revoked: the account is nobody's.
    const user = s.db.select().from(invites).get()!.usedBy!
    revokeUser(s.db, user)
    expect((await check(initData(77, s.clock.now()))).status).toBe(403)
  })

  test('refuses the admin’s account, one already bound, another origin; the invite stays', async () => {
    const s = setup()
    const token = await invite(s)
    expect((await accept(s, token, OWNER)).status).toBe(409)
    await s.bind(await s.bindLink(), 99)
    const taken = await accept(s, token, 99)
    expect(taken.status).toBe(409)
    expect(await taken.json()).toEqual({
      error: '这个Telegram账号已绑定其他用户',
    })
    expect((await accept(s, token, 77, 'https://evil.test')).status).toBe(403)
    const still = s.db.select().from(invites).get()!
    expect(still.usedAt).toBeNull()
    expect((await accept(s, token, 77)).status).toBe(200)
  })

  test('has no Telegram version without a running bot', async () => {
    const s = setup({ bot: false })
    const made = await s.call(
      'POST',
      '/invites',
      { label: '小明' },
      { cookie: s.cookies.admin },
    )
    expect(
      ((await made.json()) as { mini_app_url: unknown }).mini_app_url,
    ).toBe(null)
  })
})
