// Login methods (#users/login-methods.ts): a user's passkeys and their
// Telegram account as one list, the last of which is never removed, each
// user's own alone; and the bot's /login links, which sign a browser in
// once.
import { createHmac } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import {
  loginTokens,
  passkeys,
  passkeyTokens,
  telegramBindings,
  webSessions,
} from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { addPasskey, addViewer } from '#testing/users.ts'
import { createLoginTokens, LOGIN_TTL } from '#users/login-links.ts'
import { adminId, revokeUser } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { addOrigin } from './origins.ts'
import { createPasskeyTokens } from './passkeys.ts'
import { createSession } from './sessions.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

const BOT = '1:test'
const OWNER = 42
const MAIN = 'https://midden.test'
const OTHER = 'https://archive.example'
const ID = '01234567-89ab-cdef-0123-456789abcdef'
const LAST = { error: '不能移除最后一种登录方式' }
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

/** Launch data Telegram signed for this bot, now. */
function initData(user: number, at: number) {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(at / 1000)),
    query_id: 'q',
    user: JSON.stringify({ id: user, first_name: 'Ann' }),
  }
  const check = Object.keys(fields)
    .toSorted()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(BOT).digest()
  const hash = createHmac('sha256', secret).update(check).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

interface Methods {
  passkeys: { id: string; name: string }[]
  telegram: {
    bot: string | null
    owner: boolean
    binding: { name: string; username: string | null } | null
    pending: { url: string } | null
  }
  can: { remove_passkey: boolean; unbind_telegram: boolean }
}

/** `telegram: false`: a server with no bot at all. */
function setup(options: { telegram?: boolean } = {}) {
  ctx = testContext()
  let time = Date.now()
  const clock = { now: () => time, advance: (ms: number) => (time += ms) }
  const telegramOn = options.telegram !== false
  const changed: string[] = []
  const notices: string[] = []
  addOrigin(ctx.db, `${MAIN}/`, OTHER)
  const app = createApi({
    ctx,
    ...(telegramOn ? { telegram: { token: BOT, owner: String(OWNER) } } : {}),
    webAppUrl: `${MAIN}/`,
    ...(telegramOn
      ? {
          bot: {
            username: () => 'MiddenBot',
            accountChanged: (id: string) => changed.push(id),
          },
        }
      : {}),
    notify: (text) => notices.push(text),
    now: clock.now,
  })
  const { db } = ctx
  const admin = adminId(db)
  const viewer = addViewer(db, '朋友')
  const cookies = {
    admin: createSession(db, admin),
    viewer: createSession(db, viewer),
  }
  const call = (
    method: string,
    path: string,
    body?: unknown,
    init: { cookie?: string; origin?: string; userAgent?: string } = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        Origin: init.origin ?? MAIN,
        'Content-Type': 'application/json',
        ...(init.cookie ? { Cookie: `${SESSION_COOKIE}=${init.cookie}` } : {}),
        ...(init.userAgent ? { 'User-Agent': init.userAgent } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const cookieOf = (response: Response) =>
    /^__Host-midden=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1]
  const whoami = async (cookie: string | undefined) =>
    (
      (await (await call('GET', '/session', undefined, { cookie })).json()) as {
        user?: { id: string }
      }
    ).user?.id
  const methods = async (cookie: string) =>
    (await (
      await call('GET', '/login-methods', undefined, { cookie })
    ).json()) as Methods
  /** Bind a Telegram account to whoever `cookie` is, through their link. */
  async function bind(account: number, cookie = cookies.viewer) {
    const made = await call('POST', '/login-methods/telegram', undefined, {
      cookie,
    })
    expect(made.status).toBe(200)
    const { url } = (await made.json()) as { url: string }
    const bound = await call('POST', '/auth/telegram/bind', {
      token: url.split('b_', 2)[1]!,
      init_data: initData(account, clock.now()),
    })
    expect(bound.status).toBe(200)
  }
  const removePasskey = (id: string, cookie = cookies.viewer, query = '') =>
    call('DELETE', `/login-methods/passkeys/${id}${query}`, undefined, {
      cookie,
    })
  const unbind = (cookie = cookies.viewer) =>
    call('DELETE', '/login-methods/telegram', undefined, { cookie })
  const passkeysOf = (user: string) =>
    db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(eq(passkeys.userId, user))
      .all()
      .map((row) => row.id)
  return {
    db,
    clock,
    changed,
    notices,
    admin,
    viewer,
    cookies,
    call,
    cookieOf,
    whoami,
    methods,
    bind,
    removePasskey,
    unbind,
    passkeysOf,
  }
}

describe('login methods', () => {
  test('one list: their passkeys, their Telegram account, and what may be removed', async () => {
    const s = setup()
    const passkey = addPasskey(s.db, s.viewer)
    expect(await s.methods(s.cookies.viewer)).toEqual({
      passkeys: [
        {
          id: passkey,
          name: 'Test',
          rp_id: 'midden.test',
          created_at: expect.any(String),
        },
      ],
      telegram: {
        bot: 'MiddenBot',
        owner: false,
        binding: null,
        pending: null,
      },
      // The one passkey is all they have.
      can: { remove_passkey: false, unbind_telegram: false },
    })
    await s.bind(99)
    expect(await s.methods(s.cookies.viewer)).toMatchObject({
      telegram: {
        owner: false,
        binding: { name: 'Ann', username: null },
        pending: null,
      },
      can: { remove_passkey: true, unbind_telegram: true },
    })
    // The admin's Telegram is OWNER_TELEGRAM_ID: there, and not theirs to
    // unbind. With it, even their only passkey may go.
    expect(await s.methods(s.cookies.admin)).toEqual({
      passkeys: [],
      telegram: { bot: 'MiddenBot', owner: true, binding: null, pending: null },
      can: { remove_passkey: true, unbind_telegram: false },
    })
  })

  test('the last method stays: a passkey alone, Telegram alone', async () => {
    const s = setup()
    const passkey = addPasskey(s.db, s.viewer)
    const other = createSession(s.db, s.viewer)
    // Refused whole: the passkey is kept and no other session ends.
    const kept = await s.removePasskey(
      passkey,
      s.cookies.viewer,
      '?sign_out_others=true',
    )
    expect([kept.status, await kept.json()]).toEqual([409, LAST])
    expect(s.passkeysOf(s.viewer)).toEqual([passkey])
    expect(await s.whoami(other)).toBe(s.viewer)

    await s.bind(99)
    expect((await s.removePasskey(passkey)).status).toBe(204)
    expect(s.passkeysOf(s.viewer)).toEqual([])
    // Telegram is now the last, and the bot is told nothing.
    s.changed.length = 0
    const bound = await s.unbind()
    expect([bound.status, await bound.json()]).toEqual([409, LAST])
    expect(s.db.select().from(telegramBindings).all()).toHaveLength(1)
    expect(s.changed).toEqual([])
    expect((await s.methods(s.cookies.viewer)).can.unbind_telegram).toBe(false)
  })

  test('with two, either goes, and then the other stays', async () => {
    const s = setup()
    const first = addPasskey(s.db, s.viewer)
    const second = addPasskey(s.db, s.viewer)
    expect((await s.removePasskey(first)).status).toBe(204)
    expect((await s.removePasskey(second)).status).toBe(409)
    await s.bind(99)
    // Telegram first this time: the passkey is then the last.
    expect((await s.unbind()).status).toBe(204)
    expect(s.db.select().from(telegramBindings).all()).toEqual([])
    expect(s.changed).toEqual(['99', '99'])
    expect((await s.removePasskey(second)).status).toBe(409)
    expect(s.passkeysOf(s.viewer)).toEqual([second])
  })

  test('the admin’s Telegram is the server’s: never bound or unbound, and their last passkey may go', async () => {
    const s = setup()
    const passkey = addPasskey(s.db, s.admin)
    const refused = await s.unbind(s.cookies.admin)
    expect([refused.status, await refused.json()]).toEqual([
      409,
      { error: '管理员的Telegram由服务器配置，不能解绑' },
    ])
    expect(
      (
        await s.call('POST', '/login-methods/telegram', undefined, {
          cookie: s.cookies.admin,
        })
      ).status,
    ).toBe(409)
    // OWNER_TELEGRAM_ID still signs them in, in the Mini App and by the
    // bot's links.
    expect((await s.removePasskey(passkey, s.cookies.admin)).status).toBe(204)
    expect(s.notices).toEqual(['已删除通行密钥：Test（midden.test）'])
    const login = await s.call('POST', '/auth/telegram', {
      init_data: initData(OWNER, s.clock.now()),
    })
    expect(await s.whoami(s.cookieOf(login))).toBe(s.admin)
  })

  test('without a bot Telegram signs nobody in: the admin’s last passkey stays, and a binding left over does not count', async () => {
    const s = setup({ telegram: false })
    const first = addPasskey(s.db, s.admin)
    const second = addPasskey(s.db, s.admin)
    expect(await s.methods(s.cookies.admin)).toMatchObject({
      telegram: { bot: null, owner: false, binding: null },
      can: { remove_passkey: true, unbind_telegram: false },
    })
    expect((await s.removePasskey(first, s.cookies.admin)).status).toBe(204)
    const last = await s.removePasskey(second, s.cookies.admin)
    expect([last.status, await last.json()]).toEqual([409, LAST])
    expect(s.passkeysOf(s.admin)).toEqual([second])
    expect((await s.methods(s.cookies.admin)).can.remove_passkey).toBe(false)

    // A viewer bound while there was a bot.
    const passkey = addPasskey(s.db, s.viewer)
    s.db
      .insert(telegramBindings)
      .values({ userId: s.viewer, telegramId: '99', name: 'Ann' })
      .run()
    expect((await s.methods(s.cookies.viewer)).can).toEqual({
      remove_passkey: false,
      unbind_telegram: true,
    })
    expect((await s.removePasskey(passkey)).status).toBe(409)
    expect((await s.unbind()).status).toBe(204)
    expect(s.db.select().from(telegramBindings).all()).toEqual([])
  })

  test('each user lists and changes only their own; another’s passkey is 404', async () => {
    const s = setup()
    const mine = [addPasskey(s.db, s.viewer), addPasskey(s.db, s.viewer)]
    const other = addViewer(s.db, '另一个')
    const others = [addPasskey(s.db, other), addPasskey(s.db, other)]
    const admins = [addPasskey(s.db, s.admin), addPasskey(s.db, s.admin)]
    await s.bind(98, createSession(s.db, other))
    expect(
      (await s.methods(s.cookies.viewer)).passkeys.map((p) => p.id),
    ).toEqual(mine)
    expect((await s.methods(s.cookies.viewer)).telegram.binding).toBeNull()
    // A viewer on another viewer's and the admin's; the admin on a
    // viewer's: managing users is `/users`, not this.
    for (const [cookie, id] of [
      [s.cookies.viewer, others[0]!],
      [s.cookies.viewer, admins[0]!],
      [s.cookies.admin, mine[0]!],
      [s.cookies.viewer, ID],
    ] as const) {
      const renamed = await s.call(
        'PATCH',
        `/login-methods/passkeys/${id}`,
        { name: 'taken' },
        { cookie },
      )
      expect(renamed.status).toBe(404)
      expect(
        (await s.removePasskey(id, cookie, '?sign_out_others=true')).status,
      ).toBe(404)
    }
    expect(s.passkeysOf(other)).toEqual(others)
    expect(s.passkeysOf(s.admin)).toEqual(admins)
    expect(s.passkeysOf(s.viewer)).toEqual(mine)
    expect(
      s.db.select({ name: passkeys.name }).from(passkeys).all(),
    ).not.toContainEqual({ name: 'taken' })
    // Unbinding is one's own: the other viewer's account stays bound.
    expect((await s.unbind()).status).toBe(204)
    expect(
      s.db
        .select({ user: telegramBindings.userId })
        .from(telegramBindings)
        .all(),
    ).toEqual([{ user: other }])
    // Nobody signed in, a session that is none, a revoked user's.
    for (const cookie of [undefined, 'f'.repeat(64)])
      for (const [method, path] of [
        ['GET', '/login-methods'],
        ['POST', '/login-methods/passkeys/options'],
        ['DELETE', `/login-methods/passkeys/${mine[0]}`],
        ['POST', '/login-methods/telegram'],
        ['DELETE', '/login-methods/telegram'],
      ] as const)
        expect((await s.call(method, path, undefined, { cookie })).status).toBe(
          401,
        )
    revokeUser(s.db, s.viewer)
    expect((await s.unbind()).status).toBe(401)
    // A session writes only from the web app's own origins.
    expect(
      (
        await s.call('DELETE', '/login-methods/telegram', undefined, {
          cookie: createSession(s.db, other),
          origin: 'https://evil.test',
        })
      ).status,
    ).toBe(403)
    expect(s.db.select().from(telegramBindings).all()).toHaveLength(1)
  })

  test('unbinding ends the links the bot gave that account', async () => {
    const s = setup()
    addPasskey(s.db, s.viewer)
    await s.bind(99)
    createPasskeyTokens(s.db, s.viewer, [MAIN], s.clock.now())
    const [link] = createLoginTokens(s.db, s.viewer, [MAIN], s.clock.now())
    // The admin's are their own.
    createLoginTokens(s.db, s.admin, [MAIN], s.clock.now())
    expect((await s.unbind()).status).toBe(204)
    expect(s.db.select().from(passkeyTokens).all()).toEqual([])
    expect(
      s.db.select({ user: loginTokens.userId }).from(loginTokens).all(),
    ).toEqual([{ user: s.admin }])
    expect(
      (await s.call('POST', '/auth/telegram/link', { token: link!.token }))
        .status,
    ).toBe(403)
  })
})

describe('unbinding Telegram', () => {
  test('ends the sessions Telegram signed in, but the one that asks', async () => {
    const s = setup()
    addPasskey(s.db, s.viewer)
    await s.bind(99)
    // The Mini App on two devices, a browser by a login link, and the
    // browser that unbinds, signed in otherwise.
    const miniApp = async (userAgent: string) =>
      s.cookieOf(
        await s.call(
          'POST',
          '/auth/telegram',
          { init_data: initData(99, s.clock.now()) },
          { userAgent },
        ),
      )!
    const phone = await miniApp('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')
    const desktop = await miniApp(CHROME)
    const [link] = createLoginTokens(s.db, s.viewer, [MAIN], s.clock.now())
    const browser = s.cookieOf(
      await s.call('POST', '/auth/telegram/link', { token: link!.token }),
    )!
    const other = createSession(s.db, s.viewer, {
      method: 'passkey',
      origin: MAIN,
    })
    for (const cookie of [phone, desktop, browser, other])
      expect(await s.whoami(cookie)).toBe(s.viewer)
    // Another user's Telegram session is none of this.
    const admins = s.cookieOf(
      await s.call('POST', '/auth/telegram', {
        init_data: initData(OWNER, s.clock.now()),
      }),
    )!

    expect((await s.unbind()).status).toBe(204)
    for (const cookie of [phone, desktop, browser])
      expect(
        (await s.call('GET', '/session', undefined, { cookie })).status,
      ).toBe(401)
    // They can make no bind link to take the account back.
    expect(
      (
        await s.call('POST', '/login-methods/telegram', undefined, {
          cookie: phone,
        })
      ).status,
    ).toBe(401)
    expect(await s.whoami(other)).toBe(s.viewer)
    expect(await s.whoami(s.cookies.viewer)).toBe(s.viewer)
    expect(await s.whoami(admins)).toBe(s.admin)
  })

  test('from the Mini App keeps that one session; refused, it ends none', async () => {
    const s = setup()
    await s.bind(99)
    const miniApp = s.cookieOf(
      await s.call('POST', '/auth/telegram', {
        init_data: initData(99, s.clock.now()),
      }),
    )!
    const [link] = createLoginTokens(s.db, s.viewer, [MAIN], s.clock.now())
    const browser = s.cookieOf(
      await s.call('POST', '/auth/telegram/link', { token: link!.token }),
    )!
    // Telegram is all they have: nothing is unbound, nothing ends.
    expect((await s.unbind(miniApp)).status).toBe(409)
    expect(await s.whoami(browser)).toBe(s.viewer)
    const [again] = createLoginTokens(s.db, s.viewer, [MAIN], s.clock.now())
    addPasskey(s.db, s.viewer)
    expect((await s.unbind(miniApp)).status).toBe(204)
    expect(await s.whoami(miniApp)).toBe(s.viewer)
    expect(
      (await s.call('GET', '/session', undefined, { cookie: browser })).status,
    ).toBe(401)
    expect(
      (await s.call('POST', '/auth/telegram/link', { token: again!.token }))
        .status,
    ).toBe(403)
  })
})

describe('removing a domain', () => {
  const HOST = new URL(OTHER).hostname
  const BLOCKED = {
    error: '管理员最后的通行密钥在这个域名上，删除后将无法登录',
  }
  /** The other domain as the admin's list has it. */
  const listed = async (s: ReturnType<typeof setup>) =>
    (
      (await (
        await s.call('GET', '/origins', undefined, { cookie: s.cookies.admin })
      ).json()) as { id?: string; origin: string; blocked: boolean }[]
    ).find((o) => o.origin === OTHER)
  const remove = async (s: ReturnType<typeof setup>) =>
    s.call('DELETE', `/origins/${(await listed(s))!.id}`, undefined, {
      cookie: s.cookies.admin,
    })

  test('is refused whole when the admin’s last passkey is there and no bot runs', async () => {
    const s = setup({ telegram: false })
    const passkey = addPasskey(s.db, s.admin, HOST)
    const viewers = addPasskey(s.db, s.viewer, HOST)
    createPasskeyTokens(s.db, s.admin, [OTHER], s.clock.now())
    expect((await listed(s))!.blocked).toBe(true)
    const refused = await remove(s)
    expect([refused.status, await refused.json()]).toEqual([409, BLOCKED])
    // Nothing went: the domain, its passkeys, its links.
    expect((await listed(s))!.origin).toBe(OTHER)
    expect(s.passkeysOf(s.admin)).toEqual([passkey])
    expect(s.passkeysOf(s.viewer)).toEqual([viewers])
    expect(s.db.select().from(passkeyTokens).all()).toHaveLength(1)
    expect(s.notices).toEqual([])
    // A passkey of theirs on another domain, and it goes as before.
    const kept = addPasskey(s.db, s.admin)
    expect((await listed(s))!.blocked).toBe(false)
    const removed = await remove(s)
    expect([removed.status, await removed.json()]).toEqual([
      200,
      { passkeys: 2 },
    ])
    expect(s.passkeysOf(s.admin)).toEqual([kept])
    expect(await listed(s)).toBeUndefined()
  })

  test('goes with the admin’s last passkey while a bot runs: Telegram is theirs', async () => {
    const s = setup()
    addPasskey(s.db, s.admin, HOST)
    expect((await listed(s))!.blocked).toBe(false)
    expect((await remove(s)).status).toBe(200)
    expect(s.passkeysOf(s.admin)).toEqual([])
  })

  test('is not bound by a viewer’s last passkey, nor by an admin with none there', async () => {
    const s = setup({ telegram: false })
    // The admin signs in elsewhere; the viewer only here.
    const admins = addPasskey(s.db, s.admin)
    addPasskey(s.db, s.viewer, HOST)
    expect((await listed(s))!.blocked).toBe(false)
    expect((await remove(s)).status).toBe(200)
    expect(s.passkeysOf(s.viewer)).toEqual([])
    expect(s.passkeysOf(s.admin)).toEqual([admins])
  })

  test('is not bound when the admin has no passkey at all', async () => {
    const s = setup({ telegram: false })
    addPasskey(s.db, s.viewer, HOST)
    expect((await listed(s))!.blocked).toBe(false)
    expect((await remove(s)).status).toBe(200)
  })

  test('says ahead how many users it leaves with no login method', async () => {
    const s = setup()
    const stranded = async () =>
      (
        (await (
          await s.call('GET', '/origins', undefined, {
            cookie: s.cookies.admin,
          })
        ).json()) as { origin: string; stranded: number }[]
      ).map((o) => o.stranded)
    // Nobody has a passkey there yet.
    expect(await stranded()).toEqual([0, 0])
    // The viewer only there; another only there too, but with Telegram;
    // a third there and elsewhere; the admin there, with a bot.
    addPasskey(s.db, s.viewer, HOST)
    const bound = addViewer(s.db, '有Telegram')
    addPasskey(s.db, bound, HOST)
    await s.bind(98, createSession(s.db, bound))
    const both = addViewer(s.db, '两个域名')
    addPasskey(s.db, both, HOST)
    addPasskey(s.db, both)
    addPasskey(s.db, s.admin, HOST)
    expect(await stranded()).toEqual([0, 1])
    // A second one with nothing else.
    addPasskey(s.db, addViewer(s.db, '另一个'), HOST)
    expect(await stranded()).toEqual([0, 2])
    // It is said, not refused: the domain goes, and they with it.
    expect((await remove(s)).status).toBe(200)
    expect(s.passkeysOf(s.viewer)).toEqual([])
  })

  test('without a bot a binding left over saves nobody from it', async () => {
    const s = setup({ telegram: false })
    addPasskey(s.db, s.admin)
    addPasskey(s.db, s.viewer, HOST)
    s.db
      .insert(telegramBindings)
      .values({ userId: s.viewer, telegramId: '99', name: 'Ann' })
      .run()
    expect((await listed(s)) as unknown).toMatchObject({ stranded: 1 })
  })

  test('keeps the passkeys of a host another domain still serves', async () => {
    const s = setup({ telegram: false })
    const passkey = addPasskey(s.db, s.admin, HOST)
    addOrigin(s.db, `${MAIN}/`, `${OTHER}:8443`)
    expect((await listed(s))!.blocked).toBe(false)
    expect((await remove(s)).status).toBe(200)
    expect(s.passkeysOf(s.admin)).toEqual([passkey])
  })
})

describe('login links', () => {
  const GONE = { error: '链接已失效，请在Telegram中重新发送 /login' }
  const open = (
    s: ReturnType<typeof setup>,
    token: string,
    init: { origin?: string; userAgent?: string } = {},
  ) => s.call('POST', '/auth/telegram/link', { token }, init)
  const linksOf = (s: ReturnType<typeof setup>, user: string) =>
    Object.fromEntries(
      createLoginTokens(s.db, user, [MAIN, OTHER], s.clock.now()).map(
        ({ origin, token }) => [origin, token],
      ),
    )

  test('sign a browser in as whoever asked the bot, once, on the link’s own origin', async () => {
    const s = setup()
    const links = linksOf(s, s.viewer)
    // The other origin's link is nothing here, and is not spent by it.
    const elsewhere = await open(s, links[OTHER]!)
    expect([elsewhere.status, await elsewhere.json()]).toEqual([403, GONE])
    // Nor from a site that is not the web app's.
    expect(
      (await open(s, links[MAIN]!, { origin: 'https://evil.test' })).status,
    ).toBe(403)
    const signedIn = await open(s, links[MAIN]!, { userAgent: CHROME })
    expect(signedIn.status).toBe(204)
    expect(await s.whoami(s.cookieOf(signedIn))).toBe(s.viewer)
    // A browser's session, named as one.
    expect(
      s.db
        .select({ method: webSessions.method, device: webSessions.device })
        .from(webSessions)
        .where(eq(webSessions.origin, MAIN))
        .all(),
    ).toEqual([{ method: 'telegram_link', device: 'Chrome · macOS' }])
    // Once.
    const again = await open(s, links[MAIN]!)
    expect([again.status, await again.json()]).toEqual([403, GONE])
    expect(s.cookieOf(again)).toBeUndefined()
    // Signed in, the links /login made with it for other domains go too.
    expect(s.db.select().from(loginTokens).all()).toEqual([])
    expect((await open(s, links[OTHER]!, { origin: OTHER })).status).toBe(403)
    // A viewer's sign-in says nothing to the bot's owner.
    expect(s.notices).toEqual([])
  })

  test('a link of another domain, before any is used, works there; only its own user’s others go', async () => {
    const s = setup()
    const links = linksOf(s, s.viewer)
    const admins = linksOf(s, s.admin)
    const there = await open(s, links[OTHER]!, { origin: OTHER })
    expect(there.status).toBe(204)
    expect(await s.whoami(s.cookieOf(there))).toBe(s.viewer)
    expect((await open(s, links[MAIN]!)).status).toBe(403)
    // The admin's two are untouched.
    expect(
      s.db.select({ user: loginTokens.userId }).from(loginTokens).all(),
    ).toEqual([{ user: s.admin }, { user: s.admin }])
    expect((await open(s, admins[MAIN]!)).status).toBe(204)
  })

  test('opened where someone is signed in, the switch ends that session; a dead link ends none', async () => {
    const s = setup()
    const links = linksOf(s, s.viewer)
    const cookie = s.cookies.admin
    const openAs = (token: string) =>
      s.call('POST', '/auth/telegram/link', { token }, { cookie })
    expect((await openAs('x'.repeat(43))).status).toBe(403)
    expect(await s.whoami(cookie)).toBe(s.admin)
    const switched = await openAs(links[MAIN]!)
    expect(switched.status).toBe(204)
    expect(await s.whoami(s.cookieOf(switched))).toBe(s.viewer)
    // The admin's session in this browser is over, not left behind.
    expect(
      (await s.call('GET', '/session', undefined, { cookie })).status,
    ).toBe(401)
    // The viewer's own other session is not this browser's: it stays.
    expect(await s.whoami(s.cookies.viewer)).toBe(s.viewer)
  })

  test('a sign-in that cannot be finished leaves the link good', async () => {
    const s = setup()
    const links = linksOf(s, s.viewer)
    // The session cannot be written, as when the database is busy.
    s.db.run(
      sql`CREATE TRIGGER no_sessions BEFORE INSERT ON web_sessions
        BEGIN SELECT RAISE(ABORT, 'database is locked'); END`,
    )
    const failed = await open(s, links[MAIN]!)
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect(s.cookieOf(failed)).toBeUndefined()
    // Neither spent nor signed in; the other domain's link is there too.
    expect(s.db.select().from(loginTokens).all()).toHaveLength(2)
    expect(s.db.select().from(webSessions).all()).toHaveLength(2)
    s.db.run(sql`DROP TRIGGER no_sessions`)
    const retried = await open(s, links[MAIN]!)
    expect(retried.status).toBe(204)
    expect(await s.whoami(s.cookieOf(retried))).toBe(s.viewer)
  })

  test('expire after 10 minutes; asking again ends the last; a token never issued is nothing', async () => {
    const s = setup()
    const first = linksOf(s, s.viewer)
    const second = linksOf(s, s.viewer)
    expect((await open(s, first[MAIN]!)).status).toBe(403)
    s.clock.advance(LOGIN_TTL - 1)
    const third = linksOf(s, s.admin)
    s.clock.advance(1)
    const late = await open(s, second[MAIN]!)
    expect([late.status, await late.json()]).toEqual([403, GONE])
    expect(s.cookieOf(late)).toBeUndefined()
    // The admin's, a millisecond old, is good; the bot tells them of it.
    const admin = await open(s, third[MAIN]!, { userAgent: CHROME })
    expect(admin.status).toBe(204)
    expect(await s.whoami(s.cookieOf(admin))).toBe(s.admin)
    expect(s.notices).toEqual([
      '已用登录链接登录：Chrome · macOS（midden.test）',
    ])
    expect((await open(s, 'x'.repeat(43))).status).toBe(403)
    expect((await open(s, 'short')).status).toBe(400)
    // Only digests are kept.
    expect(JSON.stringify(s.db.select().from(loginTokens).all())).not.toContain(
      third[OTHER]!,
    )
  })

  test('a revoked user’s links are gone, and a removed domain’s', async () => {
    const s = setup()
    const links = linksOf(s, s.viewer)
    revokeUser(s.db, s.viewer)
    expect(s.db.select().from(loginTokens).all()).toEqual([])
    expect((await open(s, links[MAIN]!)).status).toBe(403)
    const admins = linksOf(s, s.admin)
    const origins = (await (
      await s.call('GET', '/origins', undefined, { cookie: s.cookies.admin })
    ).json()) as { id?: string; origin: string }[]
    const other = origins.find((o) => o.origin === OTHER)!
    expect(
      (
        await s.call('DELETE', `/origins/${other.id}`, undefined, {
          cookie: s.cookies.admin,
        })
      ).status,
    ).toBe(200)
    expect(
      s.db.select({ origin: loginTokens.origin }).from(loginTokens).all(),
    ).toEqual([{ origin: MAIN }])
    expect((await open(s, admins[OTHER]!, { origin: OTHER })).status).toBe(403)
  })

  test('the Mini App’s next launch leaves a link’s session alone', async () => {
    const s = setup()
    const links = linksOf(s, s.admin)
    const browser = s.cookieOf(
      await open(s, links[MAIN]!, { userAgent: CHROME }),
    )
    for (let i = 0; i < 2; i++)
      await s.call(
        'POST',
        '/auth/telegram',
        { init_data: initData(OWNER, s.clock.now()) },
        { userAgent: CHROME },
      )
    expect(await s.whoami(browser)).toBe(s.admin)
    expect(
      s.db
        .select({ method: webSessions.method })
        .from(webSessions)
        .where(eq(webSessions.origin, MAIN))
        .all()
        .map((row) => row.method)
        .toSorted(),
    ).toEqual(['telegram', 'telegram_link'])
  })

  test('without a bot there is no such sign-in, and the login page is told of none', async () => {
    const s = setup({ telegram: false })
    const links = linksOf(s, s.admin)
    expect((await open(s, links[MAIN]!)).status).toBe(404)
    expect(await (await s.call('GET', '/auth/telegram')).json()).toEqual({
      bot: null,
    })
  })
})
