// What a user who is not the admin reads of the admin's (docs/design/
// multi-user.md §8.2, §10.12): the routes open to them, asked with many
// parameters over an archive whose admin's tags, notes, folders (one
// publicly shared), personal capture account, records, notes on users and
// invite labels carry unique strings, never answer with any of them; the
// admin's tag or folder answers exactly as one that does not exist; and
// what the read caches keep never mixes the admin's answers with theirs.
// Two users' own organisation against each other: user-namespaces.test.ts.
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { backup } from 'node:sqlite'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { addAccount } from '#accounts/accounts.ts'
import { pooledReads } from '#agent/runner.ts'
import { resolveOptions } from '#capture/options.ts'
import { setWatch } from '#capture/watches.ts'
import { users } from '#db/schema.ts'
import { updateAnnotation } from '#library/annotations.ts'
import { createFolder } from '#library/folders.ts'
import { createShare } from '#library/shares.ts'
import { QueryPool, READ_THREAD } from '#reads/pool.ts'
import { agentFixture, type AgentFixture } from '#testing/agent.ts'
import { countedFolders } from '#testing/library.ts'
import { addUser } from '#testing/users.ts'
import { createToken } from '#tokens/tokens.ts'
import { createInvite } from '#users/invites.ts'
import { adminId } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { pooledWebReads } from './offload.ts'
import { createSession } from './sessions.ts'
import type { ReadThreadData } from '#reads/thread.ts'
import type { Principal } from '#users/principal.ts'

const WEB = 'https://midden.test/'
const ORIGIN = new URL(WEB).origin
const MISSING = '0193a0b0-0000-7000-8000-000000000000'

let fixture: AgentFixture | undefined
let pool: QueryPool | undefined
afterEach(async () => {
  await pool?.close()
  pool = undefined
  await fixture?.ctx.queue.stop()
  fixture = undefined
})

/**
 * The agent fixture's archive, and what only the admin may see: a tag on a
 * post and on an account (which covers its posts), notes, a folder kept
 * private (selecting by the tag), their personal capture account, a
 * publicly shared folder whose own query names the tag and the private
 * folder (Q132: theirs alone too), the admin's notes on the user and on
 * another, and a pending invite's label.
 */
async function canaries() {
  fixture = await agentFixture()
  const { ctx, ids } = fixture
  const db = ctx.db
  const tag = 'CANARY-TAG-c1d2'
  const note = 'CANARY-NOTE-e3f4'
  updateAnnotation(db, adminId(db), ids.p1!, { tagNames: [tag], note })
  updateAnnotation(db, adminId(db), ids['7']!, {
    tagNames: [tag],
    note: `${note} 2`,
  })
  const secret = createFolder(db, adminId(db), {
    name: 'CANARY-FOLDER-a5b6',
    query: `tag:"${tag}"`,
  })
  const shared = createFolder(db, adminId(db), {
    name: 'Shared cats',
    query: `cat OR tag:"${tag}" OR folder:"CANARY-FOLDER-a5b6"`,
  })
  createShare(db, { target: 'folder', id: shared.id })
  const account = await addAccount(
    ctx,
    'fake',
    { credential: Buffer.from('alice'), name: 'CANARY-ACCOUNT-g7h8' },
    { userId: adminId(db), scope: 'personal' },
  )
  const watch = setWatch(
    ctx,
    { target: 'folder', id: secret.id },
    {
      every: { count: 1, unit: 'day' },
      options: resolveOptions({}),
      userId: adminId(db),
      admin: true,
    },
  )
  await countedFolders(db)
  const all = (sql: string) =>
    db.$client
      .prepare(sql)
      .all()
      .map((row) => row.id as string)
  const hidden = {
    strings: [
      tag,
      note,
      'CANARY-FOLDER-a5b6',
      'Shared cats',
      'CANARY-ACCOUNT-g7h8',
    ],
    ids: [
      ...all('SELECT id FROM tags'),
      secret.id,
      shared.id,
      watch,
      ...all('SELECT id FROM submissions'),
      ...all('SELECT id FROM updates'),
      account.id,
    ],
  }
  expect(hidden.ids.length).toBeGreaterThan(6)
  const user = addUser(db)
  const another = addUser(db, '另一位')
  const notes = {
    [user]: 'CANARY-USERNOTE-i9j0',
    [another]: 'CANARY-USERNOTE-k1l2',
  }
  for (const [id, note] of Object.entries(notes))
    db.update(users).set({ note }).where(eq(users.id, id)).run()
  createInvite(db, randomBytes(32), 'CANARY-INVITE-m3n4')
  hidden.strings.push(...Object.values(notes), 'CANARY-INVITE-m3n4')
  const api = createApi({ ctx, webAppUrl: WEB })
  const cookie = createSession(db, user)
  const adminCookie = createSession(db, adminId(db))
  const token = createToken(db, {
    user,
    label: 'script',
    permission: 'ro',
  }).secret
  const web = async (route: string, as = cookie) => {
    const response = await api.request(route, {
      headers: { Cookie: `${SESSION_COOKIE}=${as}`, Origin: ORIGIN },
    })
    return { status: response.status, text: await response.text() }
  }
  const agent = async (route: string, body?: unknown, as = token) => {
    const response = await fixture!.app.request(`/agent/v1${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${as}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, text: await response.text() }
  }
  return {
    ...fixture,
    db,
    tag,
    secret,
    shared,
    hidden,
    user,
    api,
    cookie,
    adminCookie,
    token,
    web,
    agent,
  }
}

type World = Awaited<ReturnType<typeof canaries>>

/** Every route open to them, with the parameters worth trying. */
function routes(w: World) {
  const { ids, db } = w
  const alice = encodeURIComponent('fake/fake.profile/7')
  const bob = encodeURIComponent('fake/fake.profile/8')
  const captureOf = (id: string) =>
    db.$client
      .prepare('SELECT id FROM captures WHERE collection_id = ? LIMIT 1')
      .get(id)!.id as string
  const entity = db.$client.prepare('SELECT id FROM entities LIMIT 1').get()!
    .id as string
  const lists = [
    '',
    '?q=cat',
    '?q=%E7%8C%AB',
    `?rel_of=${alice}&rel=following`,
    '?sort=saved',
    '?sort=storage',
    '?entity_type=fake.profile',
  ]
  const v1 = [
    ...lists.map((q) => `/collections${q}`),
    ...lists.map((q) => `/collections/count${q}`),
    ...['tag', 'folder', 'handle', 'hashtag', 'domain'].flatMap((kind) => [
      `/query/suggest?kind=${kind}`,
      `/query/suggest?kind=${kind}&prefix=C`,
    ]),
    '/collections/authors',
    '/collections/perspectives',
    `/collections/perspectives?rel_of=${alice}`,
    `/collections/compare?rel_of=${alice}&rel_of=${bob}`,
    `/collections/graph?of=${alice}`,
    `/collections/graph?of=${alice}&viewer=${bob}`,
    '/library/stats',
    '/library/stats?tz=Asia%2FTokyo',
    '/folders',
    '/tags',
    '/accounts',
    '/captures',
    '/watches',
    '/session',
    '/tokens',
    '/sessions',
    '/login-methods',
    `/entities/${entity}`,
    ...Object.values(ids).flatMap((id) => [
      `/collections/${id}`,
      `/collections/${id}/annotation`,
      `/collections/${id}/history`,
      `/collections/${id}/history/${captureOf(id)}`,
      `/collections/${id}/counts`,
      `/collections/${id}/profile-changes`,
      `/collections/${id}/follows`,
      `/collections/${id}/follow-changes`,
      `/collections/${id}/graph`,
    ]),
  ]
  const searches = ['', '?q=cat', '?sort=saved']
  const agent: [string, unknown?][] = [
    ['/whoami'],
    ['/folders'],
    ['/tags'],
    ['/capture-accounts'],
    ['/watches'],
    ...['posts', 'accounts'].flatMap((kind) =>
      searches.flatMap((q) => [
        [`/${kind}${q}`] as [string],
        [`/${kind}${q}${q ? '&' : '?'}view=full`] as [string],
      ]),
    ),
    ['/posts/batch', { ids: [ids.p1, ids.p2, ids.p3, ids.p4] }],
    ['/accounts/batch', { ids: [ids['7'], ids['8']] }],
    ['/accounts/batch', { ids: [ids['7']], view: 'compact' }],
    ...['p1', 'p2', 'p3', 'p4'].flatMap((p): [string][] => [
      [`/posts/${ids[p]}`],
      [`/posts/${ids[p]}?view=compact`],
      [`/posts/${ids[p]}/context`],
      [`/posts/${ids[p]}/metrics`],
    ]),
    ...['7', '8'].flatMap((a): [string][] => [
      [`/accounts/${ids[a]}`],
      [`/accounts/${ids[a]}/metrics`],
      [`/accounts/${ids[a]}/history`],
      [`/accounts/${ids[a]}/relations?rel=following`],
      [`/accounts/${ids[a]}/relations?rel=followers&view=full`],
      [`/accounts/${ids[a]}/relation-changes`],
    ]),
    ...[
      'author',
      'day',
      'week',
      'month',
      'hour',
      'weekday',
      'type',
      'media',
      'lang',
      'platform',
      'hashtag',
      'mention',
      'domain',
      'tag',
    ].flatMap((by): [string][] => [
      [`/aggregate?by=${by}`],
      [`/aggregate?by=${by}&q=cat`],
    ]),
  ]
  return { v1, agent }
}

/** Whether an answer gives away anything they may not see. */
function leaks(w: World, text: string): string[] {
  return [...w.hidden.strings, ...w.hidden.ids].filter((s) => text.includes(s))
}

describe('what another user reads of the admin’s', () => {
  test('no route open to them answers with a tag, a note, a private folder, a capture account or a record', async () => {
    const w = await canaries()
    const { v1, agent } = routes(w)
    expect(v1.length).toBeGreaterThan(80)
    for (const route of v1) {
      const { status, text } = await w.web(route)
      expect([route, status]).toEqual([route, 200])
      expect([route, leaks(w, text)]).toEqual([route, []])
    }
    for (const [route, body] of agent) {
      const { status, text } = await w.agent(route, body)
      expect([route, status]).toEqual([route, 200])
      expect([route, leaks(w, text)]).toEqual([route, []])
    }
    // The admin sees them, so the canaries are where a leak would show.
    const own = await w.web('/folders', w.adminCookie)
    expect(own.text).toContain('CANARY-FOLDER-a5b6')
    expect(own.text).toContain('Shared cats')
    const listed = await w.web('/users', w.adminCookie)
    expect(listed.text).toContain('CANARY-USERNOTE-i9j0')
    expect(listed.text).toContain('CANARY-USERNOTE-k1l2')
    expect((await w.web('/invites', w.adminCookie)).text).toContain(
      'CANARY-INVITE-m3n4',
    )
    const admin = createToken(w.db, {
      user: adminId(w.db),
      label: 'admin',
      permission: 'ro',
    }).secret
    expect(
      (await w.agent(`/posts/${w.ids.p1}`, undefined, admin)).text,
    ).toContain(w.tag)
  })

  test('a word only in the admin’s note finds the item for the admin, and nothing for them', async () => {
    const w = await canaries()
    const { ids } = w
    // Words no item's own content holds: the canary note's, whole and in
    // part (trigrams), and CJK ones (the CJK index).
    updateAnnotation(w.db, adminId(w.db), ids.p3!, { note: '金丝雀暗号' })
    const admin = createToken(w.db, {
      user: adminId(w.db),
      label: 'admin',
      permission: 'ro',
    }).secret
    const q = (value: string) => encodeURIComponent(value)
    const cases: [string, string[]][] = [
      ['CANARY-NOTE-e3f4', [ids.p1!, ids['7']!]],
      ['e3f4', [ids.p1!, ids['7']!]],
      ['暗号', [ids.p3!]],
      ['金丝雀', [ids.p3!]],
      ['note:e3f4', [ids.p1!, ids['7']!]],
      ['note:暗号 OR #nothing', [ids.p3!]],
    ]
    const ids_ = (text: string) =>
      (JSON.parse(text) as { items: { id: string }[] }).items.map((i) => i.id)
    for (const [word, found] of cases) {
      const account = (id: string) => id === ids['7']
      const reads: [
        (as?: string) => Promise<{ status: number; text: string }>,
        string[],
      ][] = [
        [
          (as) =>
            w.web(
              `/collections?q=${q(word)}`,
              as === admin ? w.adminCookie : as,
            ),
          found,
        ],
        [
          (as) => w.agent(`/posts?q=${q(word)}`, undefined, as),
          found.filter((id) => !account(id)),
        ],
        [
          (as) => w.agent(`/accounts?q=${q(word)}`, undefined, as),
          found.filter(account),
        ],
      ]
      for (const [read, expected] of reads) {
        // Both orders, so that neither answer is the other's kept.
        for (const first of ['user', 'admin']) {
          const answers =
            first === 'user'
              ? [await read(), await read(admin)]
              : [await read(admin), await read()].toReversed()
          const [viewed, owned] = answers as [
            { status: number; text: string },
            { status: number; text: string },
          ]
          expect([word, viewed.status, owned.status]).toEqual([word, 200, 200])
          expect([word, ids_(viewed.text)]).toEqual([word, []])
          expect([word, ids_(owned.text).toSorted()]).toEqual([
            word,
            expected.toSorted(),
          ])
          for (const id of found) expect(viewed.text).not.toContain(id)
        }
      }
      // Counts and aggregation, in both orders, from what is kept.
      for (let i = 0; i < 2; i++) {
        const counted = await w.web(`/collections/count?q=${q(word)}`)
        const owned = await w.web(
          `/collections/count?q=${q(word)}`,
          w.adminCookie,
        )
        expect([word, JSON.parse(counted.text).count]).toEqual([word, 0])
        expect(JSON.parse(owned.text).count).toBe(found.length)
        const grouped = await w.agent(`/aggregate?by=day&q=${q(word)}`)
        expect([word, JSON.parse(grouped.text).total]).toEqual([word, 0])
        const posts = found.filter((id) => id !== ids['7'])
        expect(
          JSON.parse(
            (await w.agent(`/aggregate?by=day&q=${q(word)}`, undefined, admin))
              .text,
          ).total,
        ).toBe(posts.length)
      }
    }
    // A folder's words never read notes, shared or not, for anyone.
    const folder = createFolder(w.db, adminId(w.db), {
      name: 'by note',
      query: 'e3f4',
    })
    createShare(w.db, { target: 'folder', id: folder.id })
    expect(
      ids_(
        (await w.web(`/collections?folder=${folder.id}`, w.adminCookie)).text,
      ),
    ).toEqual([])
    // Nor can a folder say note:.
    expect(() =>
      createFolder(w.db, adminId(w.db), { name: 'n', query: 'note:e3f4' }),
    ).toThrow(/note:/)
  })

  test('archive stats: they read the same counts as the admin, today’s captures and updates included', async () => {
    const w = await canaries()
    const route = '/library/stats?tz=Asia%2FTokyo'
    const asViewer = await w.web(route)
    const asAdmin = await w.web(route, w.adminCookie)
    expect([asViewer.status, asAdmin.status]).toEqual([200, 200])
    expect(leaks(w, asViewer.text)).toEqual([])
    const theirs = JSON.parse(asViewer.text) as Record<string, unknown>
    const admins = JSON.parse(asAdmin.text) as Record<string, unknown>
    expect(admins.captures_today).toBeGreaterThan(0)
    expect(theirs).toEqual(admins)
    expect(Object.values(theirs).every((n) => typeof n === 'number')).toBe(true)
  })

  test('the admin’s notes on users never reach them: not by setting their nickname, nor by the admin’s routes', async () => {
    const w = await canaries()
    const asViewer = (method: string, route: string, body?: unknown) =>
      w.api.request(route, {
        method,
        headers: {
          Cookie: `${SESSION_COOKIE}=${w.cookie}`,
          Origin: ORIGIN,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    const set = await asViewer('PATCH', '/session', { name: '新昵称' })
    const text = await set.text()
    expect([set.status, leaks(w, text)]).toEqual([200, []])
    expect(JSON.parse(text)).toMatchObject({ user: { name: '新昵称' } })
    expect(text).not.toContain('note')
    for (const [method, route, body] of [
      ['GET', '/users'],
      ['GET', '/invites'],
      ['PATCH', `/users/${w.user}`, { note: 'x' }],
    ] as const) {
      const refused = await asViewer(method, route, body)
      const answer = await refused.text()
      expect([route, refused.status, leaks(w, answer)]).toEqual([
        route,
        403,
        [],
      ])
    }
    // Their note stays as the admin left it.
    expect(
      w.db.select().from(users).where(eq(users.id, w.user)).get(),
    ).toMatchObject({ name: '新昵称', note: 'CANARY-USERNOTE-i9j0' })
  })

  test('the admin’s publicly shared folder is not theirs (Q132): it answers as none, its link still opens', async () => {
    const w = await canaries()
    expect(JSON.parse((await w.web('/folders')).text)).toEqual([])
    expect(JSON.parse((await w.agent('/folders')).text)).toEqual({ items: [] })
    expect(
      JSON.parse((await w.web('/query/suggest?kind=folder')).text),
    ).toEqual({ items: [] })
    const q = (value: string) => encodeURIComponent(value)
    for (const [read, present, absent] of [
      [(v: string) => w.web(`/collections?folder=${v}`), w.shared.id, MISSING],
      [
        (v: string) => w.web(`/collections/count?folder=${v}`),
        w.shared.id,
        MISSING,
      ],
      [(v: string) => w.agent(`/posts?folder=${v}`), w.shared.id, MISSING],
      [
        (v: string) => w.web(`/collections?q=${q(`folder:"${v}"`)}`),
        'Shared cats',
        'Shared dogs',
      ],
      [
        (v: string) => w.agent(`/posts?q=${q(`folder:${v}`)}`),
        w.shared.id,
        MISSING,
      ],
    ] as const) {
      const a = await read(present)
      const b = await read(absent)
      expect([present, a.status]).toEqual([present, b.status])
      expect(a.status).toBeGreaterThanOrEqual(400)
      expect(a.text.replaceAll(present, '·')).toBe(
        b.text.replaceAll(absent, '·'),
      )
    }
  })

  test('the admin’s tag and private folder answer as nonexistent ones, by name and by id', async () => {
    const w = await canaries()
    const same = async (
      read: (value: string) => Promise<{ status: number; text: string }>,
      present: string,
      absent: string,
    ) => {
      const a = await read(present)
      const b = await read(absent)
      expect([present, a.status]).toEqual([present, b.status])
      expect(a.text.replaceAll(present, '·')).toBe(
        b.text.replaceAll(absent, '·'),
      )
      return a
    }
    const fake = 'CANARY-TAG-zzzz'
    const q = (value: string) => encodeURIComponent(value)
    // `tag:` in a search, a count, an aggregation: an unknown tag.
    for (const read of [
      (v: string) => w.agent(`/posts?q=${q(`tag:"${v}"`)}`),
      (v: string) => w.agent(`/accounts?q=${q(`-tag:"${v}" cat`)}`),
      (v: string) => w.agent(`/aggregate?by=day&q=${q(`tag:"${v}"`)}`),
      (v: string) => w.web(`/collections?q=${q(`tag:"${v}"`)}`),
      (v: string) => w.web(`/collections/count?q=${q(`tag:"${v}" OR cat`)}`),
    ])
      expect((await same(read, w.tag, fake)).status).toBe(400)
    // By id as by name.
    const tagId = w.hidden.ids[0]!
    await same((v) => w.agent(`/posts?q=${q(`tag:${v}`)}`), tagId, MISSING)
    // The tag parameters, of the agent API and the web app's list.
    for (const key of ['tag', 'not_tag']) {
      await same((v) => w.agent(`/posts?${key}=${q(v)}`), w.tag, fake)
      await same((v) => w.web(`/collections?${key}=${v}`), tagId, MISSING)
      await same((v) => w.web(`/collections/count?${key}=${v}`), tagId, MISSING)
    }
    // `folder:` and `folder=`.
    await same(
      (v) => w.agent(`/posts?q=${q(`folder:"${v}"`)}`),
      'CANARY-FOLDER-a5b6',
      'CANARY-FOLDER-zzzz',
    )
    await same(
      (v) => w.web(`/collections?q=${q(`folder:${v}`)}`),
      w.secret.id,
      MISSING,
    )
    for (const read of [
      (v: string) => w.agent(`/posts?folder=${v}`),
      (v: string) => w.web(`/collections?folder=${v}`),
      (v: string) => w.web(`/collections/count?folder=${v}`),
    ])
      expect((await same(read, w.secret.id, MISSING)).status).toBe(404)
    // `by=tag` groups by their own tags: none.
    const by = await w.agent('/aggregate?by=tag')
    expect(by.status).toBe(200)
    expect(leaks(w, by.text)).toEqual([])
    // The query box has none of the admin's tags or folders.
    for (const kind of ['tag', 'folder'])
      expect(
        JSON.parse((await w.web(`/query/suggest?kind=${kind}`)).text),
      ).toEqual({ items: [] })
    // Nor do their writes reach them: not found, as nothing would be.
    const write = (method: string, route: string, body?: unknown) =>
      w.api.request(route, {
        method,
        headers: {
          Cookie: `${SESSION_COOKIE}=${w.cookie}`,
          Origin: ORIGIN,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    for (const [method, route, body] of [
      ['PATCH', `/tags/${tagId}`, { name: 'x' }],
      ['DELETE', `/tags/${tagId}`],
      ['PATCH', `/folders/${w.secret.id}`, { name: 'x' }],
      ['DELETE', `/folders/${w.shared.id}`],
      ['PATCH', `/collections/${w.ids.p2}/annotation`, { tag_ids: [tagId] }],
    ] as const) {
      const response = await write(method, route, body)
      expect([method, route, response.status]).toEqual([method, route, 404])
    }
    expect(
      JSON.parse((await w.web('/folders', w.adminCookie)).text),
    ).toHaveLength(2)
  })

  test('the read caches keep the admin’s answers and theirs apart', async () => {
    const w = await canaries()
    const admin = createToken(w.db, {
      user: adminId(w.db),
      label: 'admin',
      permission: 'ro',
    }).secret
    for (const route of ['/collections/count?q=cat', '/collections?q=cat']) {
      const theirs = await w.web(route)
      const asAdmin = await w.web(route, w.adminCookie)
      expect([route, (await w.web(route)).text]).toEqual([route, theirs.text])
      expect([route, (await w.web(route, w.adminCookie)).text]).toEqual([
        route,
        asAdmin.text,
      ])
      // Read by the same conditions, the answers are the same: no cache
      // holds what one sees and the other does not.
      expect([route, theirs.text]).toEqual([route, asAdmin.text])
    }
    // A tag the admin counts by is never answered from what the admin's
    // count kept.
    const tagged = `/collections/count?q=${encodeURIComponent(`tag:"${w.tag}"`)}`
    expect((await w.web(tagged, w.adminCookie)).status).toBe(200)
    expect((await w.web(tagged)).status).toBe(400)
    const search = `/posts?q=${encodeURIComponent(`tag:"${w.tag}"`)}`
    expect((await w.agent(search, undefined, admin)).status).toBe(200)
    expect((await w.agent(search)).status).toBe(400)
  })

  test('on the real read threads, as in place: refused, filtered and answered alike', async () => {
    const w = await canaries()
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), 'midden-user-')),
      'db',
    )
    await backup(w.db.$client, file)
    pool = new QueryPool({
      script: READ_THREAD,
      workerData: {
        databasePath: file,
        mediaDir: path.join(tmpdir(), 'unused'),
        mediaKey: new TextEncoder().encode('test'),
        types: w.reader.types,
        countPointers: w.ctx.platforms.countPointers(),
        webAppUrl: WEB,
      } satisfies ReadThreadData,
    })
    const threaded = createApi({
      ctx: w.ctx,
      webAppUrl: WEB,
      reads: pooledWebReads(pool),
    })
    const there = async (route: string) => {
      const response = await threaded.request(route, {
        headers: { Cookie: `${SESSION_COOKIE}=${w.cookie}`, Origin: ORIGIN },
      })
      return { status: response.status, text: await response.text() }
    }
    for (const route of [
      ...routes(w).v1.filter((r) => !/^\/(?:session|tokens|sessions)$/.test(r)),
      // Refused there as here.
      '/captures?scope=all',
      '/shares',
    ]) {
      const a = await there(route)
      const b = await w.web(route)
      expect([route, a.status]).toEqual([route, b.status])
      expect([route, leaks(w, a.text)]).toEqual([route, []])
    }
    // The agent API's reads by name take the principal to the thread.
    const user: Principal = {
      userId: w.user,
      role: 'user',
      via: 'token',
      permission: 'ro',
    }
    const reads = pooledReads(pool)
    const found = await reads.run(user, 'get', {
      kind: 'posts',
      refs: [w.ids.p1!],
      view: 'full',
      origin: ORIGIN,
    })
    expect(found.items).toHaveLength(1)
    expect(leaks(w, JSON.stringify(found))).toEqual([])
    // A word only in a note finds nothing for them there either.
    expect(JSON.parse((await there('/collections?q=e3f4')).text).items).toEqual(
      [],
    )
    const searched = await reads.run(user, 'search', {
      kind: 'posts',
      params: { q: ['e3f4'] },
      origin: ORIGIN,
    })
    expect(searched.items).toEqual([])
    const owned = await reads.run(
      { userId: adminId(w.db), role: 'admin', via: 'token', permission: 'ro' },
      'search',
      { kind: 'posts', params: { q: ['e3f4'] }, origin: ORIGIN },
    )
    expect(owned.items.map((i: { id: string }) => i.id)).toEqual([w.ids.p1])
    const refused = await reads
      .run(user, 'search', {
        kind: 'posts',
        params: { tag: [w.tag] },
        origin: ORIGIN,
      })
      .catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: 'invalid_request' })
  }, 30_000)
})
