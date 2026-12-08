// Users who are not the admin (docs/design/multi-user.md §10.7): every
// route refuses them unless it says `members`, and which routes say it is
// fixed by the tables here. A new route is closed to them until it is
// classified.
import { afterEach, describe, expect, test } from 'vitest'
import { members } from '#http/auth.ts'
import { threadApi } from '#reads/thread.ts'
import { agentFixture, type AgentFixture } from '#testing/agent.ts'
import { addUser } from '#testing/users.ts'
import { createToken } from '#tokens/tokens.ts'
import { adminId } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { isMarked } from './markers.ts'
import { createSession } from './sessions.ts'
import type { Database } from '#db/client.ts'
import type { Principal } from '#users/principal.ts'

const WEB = 'https://midden.test/'
const ORIGIN = new URL(WEB).origin
const ID = '01234567-89ab-cdef-0123-456789abcdef'

/**
 * `/v1` routes a user may call, with their session only, and how: `pool`
 * reads the shared pool, `own` reaches only their own rows (another's id
 * answers 404), `self` is about their own login. What the reads give them
 * is filtered at its source by who asks (`user-leaks.test.ts`,
 * `user-namespaces.test.ts`).
 */
const V1_FOR_MEMBERS = [
  'GET /session',
  'PATCH /session',
  'DELETE /session',
  // The pool: lists, counts, searches and what the query box offers, with
  // their own tags and folders.
  'GET /collections',
  'GET /collections/count',
  'GET /collections/by-link',
  'GET /query/suggest',
  'GET /collections/authors',
  'GET /collections/perspectives',
  'GET /library/stats',
  // Their own organisation: tags, notes, folders.
  'GET /tags',
  'PATCH /tags/:id',
  'DELETE /tags/:id',
  'GET /collections/:id/annotation',
  'PATCH /collections/:id/annotation',
  'GET /folders',
  'POST /folders',
  'PATCH /folders/:id',
  'DELETE /folders/:id',
  // Capturing into the pool as themselves, and their own records: another's
  // id answers 404; `scope=all` is the admin's (403).
  'POST /captures',
  'GET /captures',
  'GET /captures/:id',
  'GET /captures/:id/members',
  'POST /captures/:id/retry',
  'POST /captures/:id/retry-failed',
  'POST /captures/:id/pages',
  'POST /captures/:id/stop',
  'POST /updates',
  'POST /updates/preview',
  'POST /updates/:id/pause',
  'POST /updates/:id/resume',
  'POST /updates/:id/continue',
  'GET /jobs/:id',
  'GET /collections/:id/update',
  'GET /collections/:id/availability',
  // Capture accounts: the shared ones to use, their own to add, check,
  // remove and choose (shared ones are the admin's: 403).
  'GET /accounts',
  'POST /accounts',
  'PUT /accounts/selection',
  'POST /accounts/:id/check',
  'DELETE /accounts/:id',
  'POST /account-logins',
  'GET /account-logins/:id',
  'POST /account-logins/:id/password',
  'DELETE /account-logins/:id',
  // Their own watches, within their limits (the admin's: anyone's).
  'GET /watches',
  'PUT /watches',
  'PATCH /watches/:id',
  'DELETE /watches/:id',
  // Relations, a collection and its history.
  'GET /collections/compare',
  'GET /collections/graph',
  'GET /collections/:id',
  'GET /collections/:id/history',
  'GET /collections/:id/history/:capture',
  'GET /collections/:id/counts',
  'GET /collections/:id/profile-changes',
  'GET /collections/:id/follows',
  'GET /collections/:id/follow-changes',
  'GET /collections/:id/graph',
  'GET /entities/:id',
  // Their own login methods (passkeys, and a Telegram account: its bind
  // link, unbinding), sessions and tokens.
  'GET /login-methods',
  'POST /login-methods/passkeys/options',
  'POST /login-methods/passkeys',
  'PATCH /login-methods/passkeys/:id',
  'DELETE /login-methods/passkeys/:id',
  'POST /login-methods/telegram',
  'DELETE /login-methods/telegram',
  'GET /sessions',
  'POST /sessions/revoke-others',
  'DELETE /sessions/:id',
  'GET /tokens',
  'POST /tokens',
  'PATCH /tokens/:id',
  'POST /tokens/:id/roll',
  'GET /tokens/:id/usage',
  'DELETE /tokens/:id',
]

/** Agent API routes a user's token may call: reads, filtered alike. */
const AGENT_FOR_MEMBERS = [
  'GET /whoami',
  'GET /posts',
  'GET /accounts',
  'POST /posts/batch',
  'POST /accounts/batch',
  'GET /posts/:id',
  'GET /accounts/:id',
  'GET /posts/:id/metrics',
  'GET /accounts/:id/metrics',
  'GET /posts/:id/context',
  'GET /accounts/:id/history',
  'GET /accounts/:id/relations',
  'GET /accounts/:id/relation-changes',
  'GET /aggregate',
  'GET /folders',
  'GET /tags',
  'GET /capture-accounts',
  'GET /updates/:id',
  'GET /watches',
  'GET /jobs',
]

/** What needs no login. */
const OPEN = /^\/(?:(?:auth|public)\/|health$)/

let fixture: AgentFixture | undefined
afterEach(async () => {
  await fixture?.ctx.queue.stop()
  fixture = undefined
})

type Routes = { method: string; path: string; handler: unknown }[]

/** `METHOD /path` of every route, and of those that say `members`. */
function routesOf(routes: Routes, base = '') {
  const all = new Set<string>()
  const marked = new Set<string>()
  for (const r of routes) {
    if (r.method === 'ALL' || r.path.includes('*')) continue
    const key = `${r.method} ${r.path.slice(base.length)}`
    if (OPEN.test(r.path)) continue
    all.add(key)
    if (isMarked(r.handler, members)) marked.add(key)
  }
  return { all: [...all], marked: [...marked].toSorted() }
}

/** The rows of every table: what a refused request must leave as it was. */
function rows(db: Database): Record<string, number> {
  const tables = db.$client
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%'
        AND name NOT LIKE '%_cjk%'`,
    )
    .all()
    .map((row) => row.name as string)
  return Object.fromEntries(
    tables.map((name) => [
      name,
      Number(
        db.$client.prepare(`SELECT count(*) AS n FROM "${name}"`).get()!.n,
      ),
    ]),
  )
}

const fill = (path: string) => path.replaceAll(/:\w+/g, ID)

async function setup() {
  fixture = await agentFixture()
  const { ctx } = fixture
  const api = createApi({ ctx, webAppUrl: WEB })
  const user = addUser(ctx.db)
  const request = (
    method: string,
    path: string,
    auth: { cookie?: string; token?: string },
    body: unknown = {},
  ) =>
    api.request(path, {
      method,
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        ...(auth.cookie ? { Cookie: `${SESSION_COOKIE}=${auth.cookie}` } : {}),
        ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
      },
      ...(method === 'GET' || method === 'HEAD'
        ? {}
        : { body: JSON.stringify(body) }),
    })
  const userToken = (permission: 'ro' | 'rw' = 'ro') =>
    createToken(ctx.db, { user, label: 'v', permission }).secret
  return { ...fixture, ctx, api, user, request, userToken }
}

describe('routes open to users', () => {
  test('are exactly the tables, on /v1 and the agent API', async () => {
    const { api, app } = await setup()
    expect(routesOf(api.routes).marked).toEqual(V1_FOR_MEMBERS.toSorted())
    expect(routesOf(app.routes, '/agent/v1').marked).toEqual(
      AGENT_FOR_MEMBERS.toSorted(),
    )
  })

  test('a user’s session: every other /v1 route is 403 before it reads its input or writes; the open ones answer', async () => {
    const { ctx, api, user, request } = await setup()
    const { all } = routesOf(api.routes)
    expect(all.length).toBeGreaterThan(80)
    const before = rows(ctx.db)
    for (const route of all) {
      const [method, path] = route.split(' ') as [string, string]
      // A session of their own for each: one route signs it out.
      const cookie = createSession(ctx.db, user)
      const response = await request(method, fill(path), { cookie })
      if (V1_FOR_MEMBERS.includes(route)) {
        expect([route, response.status !== 403, response.status < 500]).toEqual(
          [route, true, true],
        )
        continue
      }
      expect([route, response.status, await response.json()]).toEqual([
        route,
        403,
        { error: '没有权限进行此操作' },
      ])
    }
    // Nothing was written but the sessions made here and what the open
    // routes did with them.
    const after = rows(ctx.db)
    const changed = Object.keys(after).filter((t) => after[t] !== before[t])
    expect(changed.toSorted()).toEqual(['web_sessions'])
  })

  test('a user’s token: all of /v1 refuses it; the agent API only reads what the table opens', async () => {
    const { ctx, api, app, request, userToken, call } = await setup()
    const before = rows(ctx.db)
    for (const permission of ['ro', 'rw'] as const) {
      const token = userToken(permission)
      for (const route of routesOf(api.routes).all) {
        const [method, path] = route.split(' ') as [string, string]
        const response = await request(method, fill(path), { token })
        expect([route, response.status, await response.json()]).toEqual([
          route,
          403,
          { error: '这个令牌只能用于 Agent API' },
        ])
      }
      for (const route of routesOf(app.routes, '/agent/v1').all) {
        const [method, path] = route.split(' ') as [string, string]
        const response = await call(fill(path), {
          token,
          method,
          ...(method === 'GET' ? {} : { body: {} }),
        })
        if (AGENT_FOR_MEMBERS.includes(route))
          expect([
            route,
            response.status !== 403,
            response.status < 500,
          ]).toEqual([route, true, true])
        else
          expect([route, response.status, response.json.error]).toEqual([
            route,
            403,
            'forbidden',
          ])
      }
    }
    const after = rows(ctx.db)
    const changed = Object.keys(after).filter((t) => after[t] !== before[t])
    expect(changed).toEqual(['api_tokens'])
  })

  test('a read thread refuses them too: the principal goes with the request', async () => {
    const { ctx, user } = await setup()
    const thread = threadApi(ctx, { webAppUrl: WEB })
    const asked = (principal: Principal, path: string) =>
      thread({
        base: '/v1',
        method: 'GET',
        url: `http://localhost/v1${path}`,
        headers: [],
        principal,
      })
    const admin: Principal = {
      userId: adminId(ctx.db),
      role: 'admin',
      via: 'session',
    }
    const them: Principal = { userId: user, role: 'user', via: 'session' }
    expect((await asked(admin, '/queue')).status).toBe(200)
    expect((await asked(them, '/collections')).status).toBe(200)
    expect((await asked(them, '/captures')).status).toBe(200)
    expect((await asked(them, '/captures?scope=all')).status).toBe(403)
    const refused = await asked(them, '/queue')
    expect(refused.status).toBe(403)
    expect(JSON.parse(new TextDecoder().decode(refused.body))).toEqual({
      error: '没有权限进行此操作',
    })
  })
})

describe('users and their own credentials', () => {
  test('GET /session says who is signed in and what the web app may offer', async () => {
    const { ctx, user, request } = await setup()
    const admin = adminId(ctx.db)
    const asAdmin = await request('GET', '/session', {
      cookie: createSession(ctx.db, admin),
    })
    expect(await asAdmin.json()).toEqual({
      user: { id: admin, name: '管理员', role: 'admin' },
      can: {
        capture: true,
        organize: true,
        tidy: true,
        share: true,
        delete: true,
        admin: true,
      },
    })
    const token = createToken(ctx.db, {
      user: admin,
      label: 'x',
      permission: 'ro',
    }).secret
    expect(
      (await (await request('GET', '/session', { token })).json()) as object,
    ).toHaveProperty('can', {
      capture: false,
      organize: false,
      tidy: false,
      share: false,
      delete: false,
      admin: false,
    })
    const asUser = await request('GET', '/session', {
      cookie: createSession(ctx.db, user),
    })
    expect(await asUser.json()).toEqual({
      user: { id: user, name: '朋友', role: 'user' },
      can: {
        capture: true,
        organize: true,
        tidy: true,
        share: false,
        delete: false,
        admin: false,
      },
    })
  })

  test('each user sees and changes only their own sessions and tokens; another’s id is 404', async () => {
    const { ctx, user, request } = await setup()
    const admin = adminId(ctx.db)
    const adminCookie = createSession(ctx.db, admin)
    const userCookie = createSession(ctx.db, user)
    const otherUserCookie = createSession(ctx.db, user)
    const adminToken = createToken(ctx.db, {
      user: admin,
      label: 'admin’s',
      permission: 'rw',
    }).token
    const made = await request('POST', '/tokens', {
      cookie: userCookie,
    })
    expect(made.status).toBe(400)
    const listed = async (cookie: string, path: string) =>
      (
        (await (await request('GET', path, { cookie })).json()) as {
          id: string
          label?: string
        }[]
      ).map((row) => row.label ?? row.id)
    expect(await listed(userCookie, '/tokens')).toEqual([])
    expect(await listed(adminCookie, '/tokens')).toEqual(['agent', 'admin’s'])
    expect((await listed(userCookie, '/sessions')).length).toBe(2)
    const adminSessions = (await (
      await request('GET', '/sessions', { cookie: adminCookie })
    ).json()) as { id: string }[]
    // Bodies the routes take, so only whose the row is is left to check.
    for (const [method, path, body] of [
      ['PATCH', `/tokens/${adminToken.id}`, { label: 'mine' }],
      ['POST', `/tokens/${adminToken.id}/roll`],
      ['GET', `/tokens/${adminToken.id}/usage`],
      ['DELETE', `/tokens/${adminToken.id}`],
      ['DELETE', `/sessions/${adminSessions[0]!.id}`],
      ['PATCH', `/login-methods/passkeys/${ID}`, { name: 'x' }],
      ['DELETE', `/login-methods/passkeys/${ID}`],
    ] as const) {
      const response = await request(method, path, { cookie: userCookie }, body)
      expect([method, path, response.status]).toEqual([method, path, 404])
    }
    // Signing out the others ends only their own.
    const revoked = await request('POST', '/sessions/revoke-others', {
      cookie: userCookie,
    })
    expect(await revoked.json()).toEqual({ revoked: 1 })
    expect(
      (await request('GET', '/session', { cookie: otherUserCookie })).status,
    ).toBe(401)
    expect(
      (await request('GET', '/session', { cookie: adminCookie })).status,
    ).toBe(200)
    expect(await listed(adminCookie, '/tokens')).toEqual(['agent', 'admin’s'])
  })

  test('a user makes read-only tokens of their own, for the agent API', async () => {
    const { ctx, user, request, call } = await setup()
    const cookie = createSession(ctx.db, user)
    const asked = (permission: string) =>
      request(
        'POST',
        '/tokens',
        { cookie },
        { label: 'script', permission, expires_at: null },
      )
    const refused = await asked('rw')
    expect([refused.status, await refused.json()]).toEqual([
      403,
      { error: '只有管理员能创建读写令牌' },
    ])
    const made = await asked('ro')
    expect(made.status).toBe(200)
    const { secret } = (await made.json()) as { secret: string }
    expect(secret).toMatch(/^mdn_ro_/)
    expect(await call('/whoami', { token: secret })).toMatchObject({
      status: 200,
      json: { user: { id: user, role: 'user' } },
    })
    expect(
      (await request('GET', '/collections', { token: secret })).status,
    ).toBe(403)
  })

  test('a revoked user’s session and tokens answer 401', async () => {
    const { ctx, user, request, userToken, call } = await setup()
    const cookie = createSession(ctx.db, user)
    const token = userToken()
    expect((await request('GET', '/session', { cookie })).status).toBe(200)
    expect((await call('/whoami', { token })).status).toBe(200)
    ctx.db.$client
      .prepare('UPDATE users SET revoked_at = ? WHERE id = ?')
      .run(Date.now(), user)
    expect((await request('GET', '/session', { cookie })).status).toBe(401)
    expect(await call('/whoami', { token })).toMatchObject({
      status: 401,
      json: { error: 'token_invalid' },
    })
  })
})
