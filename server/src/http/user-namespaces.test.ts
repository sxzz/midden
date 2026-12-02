// Each user's own tags, notes and folders (docs/design/multi-user.md §10.4):
// over one pool where the admin and another user each tag, note and keep
// folders (two of the same names), and where the other user's carry unique
// strings, the admin's answers never hold the other's, and the other's
// reads never hold the admin's; a tag or folder of someone else answers as
// one that does not exist, and no write reaches across. Then who captured
// what (§10.2). The other user reads through the library's reads and the
// agent API's, and through their own web session.
import { afterEach, describe, expect, test } from 'vitest'
import { runRead } from '#agent/reads.ts'
import { submit } from '#capture/submit.ts'
import { startUpdate } from '#capture/update-start.ts'
import { addTag, listTags, updateAnnotation } from '#library/annotations.ts'
import { countFolder } from '#library/folder-counts.ts'
import { createFolder, foldersFor, updateFolder } from '#library/folders.ts'
import { createShare } from '#library/shares.ts'
import { suggest } from '#library/suggest.ts'
import { deleteTag, renameTag } from '#library/tags.ts'
import { agentFixture, post, type AgentFixture } from '#testing/agent.ts'
import { capture } from '#testing/library.ts'
import { addUser } from '#testing/users.ts'
import { adminId } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { createSession } from './sessions.ts'
import type { Principal } from '#users/principal.ts'

const WEB = 'https://midden.test/'
const ORIGIN = new URL(WEB).origin
const MISSING = '0193a0b0-0000-7000-8000-000000000000'

let fixture: AgentFixture | undefined
afterEach(async () => {
  await fixture?.ctx.queue.stop()
  fixture = undefined
})

async function world() {
  fixture = await agentFixture()
  const { ctx, ids } = fixture
  const { db } = ctx
  const admin = adminId(db)
  const other = addUser(db, '另一位')
  // The admin's: a tag both have a tag of the same name as, a tag and a
  // note of their own, and a folder of a name both use.
  updateAnnotation(db, admin, ids.p1!, {
    tagNames: ['both', 'ADMIN-TAG-q1'],
    note: 'ADMIN-NOTE-q2 lighthouse',
  })
  const adminSame = createFolder(db, admin, {
    name: 'Same name',
    query: 'tag:both',
  })
  const adminOwn = createFolder(db, admin, {
    name: 'ADMIN-FOLDER-q3',
    query: 'tag:ADMIN-TAG-q1',
  })
  // The other user's, as they will make them.
  updateAnnotation(db, other, ids.p2!, {
    tagNames: ['both'],
    note: 'OTHER-NOTE-r2 zebrafinch',
  })
  updateAnnotation(db, other, ids.p3!, { tagNames: ['OTHER-TAG-r1'] })
  // On an account: it covers the account's posts too.
  updateAnnotation(db, other, ids['8']!, { tagNames: ['OTHER-TAG-r1'] })
  const otherSame = createFolder(db, other, {
    name: 'Same name',
    query: 'tag:both',
  })
  const otherOwn = createFolder(db, other, {
    name: 'OTHER-FOLDER-r3',
    query: 'tag:OTHER-TAG-r1 OR folder:"Same name"',
  })
  await countFolder(db, otherOwn.id)
  const tagOf = (user: string, name: string) =>
    db.$client
      .prepare('SELECT id FROM tags WHERE user_id = ? AND name = ?')
      .get(user, name)!.id as string
  const hidden = (user: string) =>
    user === admin
      ? {
          strings: ['OTHER-TAG-r1', 'OTHER-NOTE-r2', 'OTHER-FOLDER-r3'],
          ids: [
            tagOf(other, 'both'),
            tagOf(other, 'OTHER-TAG-r1'),
            otherSame.id,
            otherOwn.id,
          ],
        }
      : {
          strings: ['ADMIN-TAG-q1', 'ADMIN-NOTE-q2', 'ADMIN-FOLDER-q3'],
          ids: [
            tagOf(admin, 'both'),
            tagOf(admin, 'ADMIN-TAG-q1'),
            adminSame.id,
            adminOwn.id,
          ],
        }
  const leaks = (user: string, text: string) => {
    const { strings, ids: hiddenIds } = hidden(user)
    return [...strings, ...hiddenIds].filter((s) => text.includes(s))
  }
  const api = createApi({ ctx, webAppUrl: WEB })
  const cookie = createSession(db, admin)
  const web = async (route: string, init: RequestInit = {}) => {
    const response = await api.request(route, {
      ...init,
      headers: {
        Cookie: `${SESSION_COOKIE}=${cookie}`,
        Origin: ORIGIN,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    })
    return { status: response.status, text: await response.text() }
  }
  const agent = async (route: string, body?: unknown, method?: string) => {
    const { status, json } = await fixture!.call(route, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
    })
    return { status, text: JSON.stringify(json) }
  }
  // The other user, seeing their own tags, notes and folders.
  const theirs: Principal = { userId: other, role: 'user', via: 'session' }
  const otherCookie = createSession(db, other)
  const theirWeb = async (route: string, init: RequestInit = {}) => {
    const response = await api.request(route, {
      ...init,
      headers: {
        Cookie: `${SESSION_COOKIE}=${otherCookie}`,
        Origin: ORIGIN,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    })
    return { status: response.status, text: await response.text() }
  }
  const read = (name: string, input: unknown) =>
    JSON.stringify(
      runRead({ ...fixture!.reader, principal: theirs }, name, input),
    )
  return {
    ...fixture,
    db,
    admin,
    other,
    adminSame,
    adminOwn,
    otherSame,
    otherOwn,
    tagOf,
    leaks,
    web,
    theirWeb,
    agent,
    theirs,
    read,
  }
}

const ids_ = (text: string) =>
  (JSON.parse(text) as { items: { id: string }[] }).items.map((i) => i.id)

describe('each user’s tags, notes and folders', () => {
  test('nothing of the other user’s is in any of the admin’s answers', async () => {
    const w = await world()
    const { ids } = w
    const q = encodeURIComponent
    const queries = [
      '',
      `?q=${q('tag:both')}`,
      `?q=${q('-tag:both')}`,
      `?q=${q('folder:"Same name"')}`,
      `?q=${q('zebrafinch')}`,
      `?q=${q('note:zebrafinch')}`,
      `?tag=${w.tagOf(w.admin, 'both')}`,
      `?folder=${w.adminSame.id}`,
    ]
    const v1 = [
      ...queries.flatMap((s) => [`/collections${s}`, `/collections/count${s}`]),
      '/folders',
      '/tags',
      '/query/suggest?kind=tag',
      '/query/suggest?kind=folder',
      ...Object.values(ids).flatMap((id) => [
        `/collections/${id}`,
        `/collections/${id}/annotation`,
      ]),
    ]
    for (const route of v1) {
      const { status, text } = await w.web(route)
      expect([route, status]).toEqual([route, 200])
      expect([route, w.leaks(w.admin, text)]).toEqual([route, []])
    }
    const agent = [
      // The agent API wants exclusions scoped: all but those.
      ...queries
        .filter((s) => !s.includes('-tag'))
        .flatMap((s) =>
          ['posts', 'accounts'].flatMap((kind) => [
            `/${kind}${s}`,
            `/${kind}${s}${s ? '&' : '?'}view=full`,
          ]),
        ),
      '/tags',
      '/folders',
      '/aggregate?by=tag',
      `/aggregate?by=tag&q=${q('tag:both OR zebrafinch')}`,
      ...['p1', 'p2', 'p3'].map((p) => `/posts/${ids[p]}`),
      `/accounts/${ids['8']}`,
    ]
    for (const route of agent) {
      const { status, text } = await w.agent(route)
      expect([route, status]).toEqual([route, 200])
      expect([route, w.leaks(w.admin, text)]).toEqual([route, []])
    }
    // The other's note finds nothing for the admin; their own finds theirs.
    expect(ids_((await w.web(`/collections?q=zebrafinch`)).text)).toEqual([])
    expect(
      ids_((await w.web(`/collections?q=${q('note:zebrafinch')}`)).text),
    ).toEqual([])
    expect(ids_((await w.web(`/collections?q=lighthouse`)).text)).toEqual([
      ids.p1,
    ])
    // A name both have is the admin's own: their tag, their folder.
    expect(ids_((await w.web(`/collections?q=${q('tag:both')}`)).text)).toEqual(
      [ids.p1],
    )
    expect(
      ids_((await w.web(`/collections?folder=${w.adminSame.id}`)).text),
    ).toEqual([ids.p1])
  })

  test('nothing of the admin’s is in the other user’s reads, and theirs are theirs', async () => {
    const w = await world()
    const { ids, theirs } = w
    const search = (kind: string, params: Record<string, string[]>) =>
      w.read('search', { kind, params, origin: ORIGIN })
    const params: Record<string, string[]>[] = [
      {},
      { q: ['tag:both'] },
      { q: ['cat -tag:both'] },
      { q: ['folder:"Same name"'] },
      { q: ['folder:"OTHER-FOLDER-r3"'] },
      { q: ['lighthouse'] },
      { q: ['note:lighthouse'] },
      { tag: ['both'] },
      { folder: [w.otherOwn.id] },
    ]
    for (const p of params)
      for (const kind of ['posts', 'accounts'])
        for (const view of ['compact', 'full']) {
          const text = search(kind, { ...p, view: [view] })
          expect([p, w.leaks(w.other, text)]).toEqual([p, []])
        }
    const reads: [string, unknown][] = [
      ['tags', undefined],
      ['folders', undefined],
      ['aggregate', { params: { by: ['tag'] } }],
      [
        'get',
        {
          kind: 'posts',
          refs: [ids.p1, ids.p2, ids.p3],
          view: 'full',
          origin: ORIGIN,
        },
      ],
    ]
    for (const [name, input] of reads) {
      const text = w.read(name, input)
      expect([name, w.leaks(w.other, text)]).toEqual([name, []])
    }
    const r = { db: w.db, principal: theirs }
    expect(listTags(r).map((t) => t.name)).toEqual(['OTHER-TAG-r1', 'both'])
    expect(foldersFor(r, w.reader.types).map((f) => f.name)).toEqual([
      'Same name',
      'OTHER-FOLDER-r3',
    ])
    expect(suggest(r, 'tag').map((s) => s.value)).toEqual([
      'OTHER-TAG-r1',
      'both',
    ])
    expect(suggest(r, 'folder').map((s) => s.value)).toEqual([
      'OTHER-FOLDER-r3',
      'Same name',
    ])
    // Theirs select by their own tags and notes; the admin's note no item.
    const found = (q: string) =>
      (
        JSON.parse(search('posts', { q: [q] })) as { items: { id: string }[] }
      ).items.map((i) => i.id)
    expect(found('tag:both')).toEqual([ids.p2])
    expect(found('zebrafinch')).toEqual([ids.p2])
    expect(found('note:zebrafinch')).toEqual([ids.p2])
    expect(found('lighthouse')).toEqual([])
    // Their tag on account 8 covers its posts (p3, p4).
    expect(found('tag:OTHER-TAG-r1').toSorted()).toEqual(
      [ids.p3, ids.p4].toSorted(),
    )
    expect(found('folder:"Same name"')).toEqual([ids.p2])
    // What the query echoes names their tag.
    const echoed = JSON.parse(search('posts', { tag: ['both'] })) as {
      applied: { tag: { id: string }[] }
    }
    expect(echoed.applied.tag).toEqual([
      { id: w.tagOf(w.other, 'both'), name: 'both' },
    ])
    // Their folder counts as they selected, the admin's same-named one as
    // the admin did.
    expect(countFolder(w.db, w.otherOwn.id)!.counts.count).toBe(4)
    expect(countFolder(w.db, w.otherSame.id)!.counts.count).toBe(1)
    expect(countFolder(w.db, w.adminSame.id)!.counts.count).toBe(1)
  })

  test('another user’s tag or folder answers as one that does not exist', async () => {
    const w = await world()
    const q = encodeURIComponent
    const theirTag = w.tagOf(w.other, 'OTHER-TAG-r1')
    // The same answer but for the name or id it repeats.
    const bare = (ref: string) => ref.replaceAll('"', '')
    const same = (a: string, b: string, missing: string, found: string) =>
      expect(a.replaceAll(bare(found), 'X')).toBe(
        b.replaceAll(bare(missing), 'X'),
      )
    // The web app's lists: a tag on nothing, a folder not found.
    for (const route of ['/collections', '/collections/count']) {
      const theirs = await w.web(`${route}?tag=${theirTag}`)
      const none = await w.web(`${route}?tag=${MISSING}`)
      expect([theirs.status, theirs.text]).toEqual([none.status, none.text])
      const excluded = await w.web(`${route}?not_tag=${theirTag}`)
      expect(excluded.text).toBe((await w.web(route)).text)
    }
    const folder = await w.web(`/collections?folder=${w.otherOwn.id}`)
    const noFolder = await w.web(`/collections?folder=${MISSING}`)
    expect([folder.status, folder.text]).toEqual([
      noFolder.status,
      noFolder.text,
    ])
    for (const [theirs, none] of [
      ['tag:OTHER-TAG-r1', 'tag:NO-SUCH-TAG'],
      ['folder:"OTHER-FOLDER-r3"', 'folder:"NO-SUCH-FOLDER"'],
      [`tag:${theirTag}`, `tag:${MISSING}`],
      [`folder:${w.otherOwn.id}`, `folder:${MISSING}`],
    ] as const) {
      const a = await w.web(`/collections?q=${q(theirs)}`)
      const b = await w.web(`/collections?q=${q(none)}`)
      expect(a.status).toBe(400)
      same(a.text, b.text, none.split(':', 2)[1]!, theirs.split(':', 2)[1]!)
      const c = await w.agent(`/posts?q=${q(theirs)}`)
      const d = await w.agent(`/posts?q=${q(none)}`)
      expect(c.status).toBe(400)
      same(c.text, d.text, none.split(':', 2)[1]!, theirs.split(':', 2)[1]!)
    }
    for (const [param, theirs] of [
      ['tag', theirTag],
      ['folder', w.otherOwn.id],
    ]) {
      const a = await w.agent(`/posts?${param}=${theirs}`)
      const b = await w.agent(`/posts?${param}=${MISSING}`)
      expect(a.status).toBe(b.status)
      same(a.text, b.text, MISSING, theirs!)
    }
    // Writes: not found, and nothing of theirs moved.
    const before = w.read('tags', undefined)
    for (const [method, route, body] of [
      ['PATCH', `/tags/${theirTag}`, { name: 'mine now' }],
      ['DELETE', `/tags/${theirTag}`, undefined],
      ['PATCH', `/folders/${w.otherOwn.id}`, { name: 'mine now' }],
      ['DELETE', `/folders/${w.otherOwn.id}`, undefined],
      ['PATCH', `/collections/${w.ids.p3}/annotation`, { tag_ids: [theirTag] }],
      ['POST', '/shares', { target: 'folder', id: w.otherOwn.id }],
      ['POST', '/updates', { target: { target: 'folder', id: w.otherOwn.id } }],
      [
        'PUT',
        '/watches',
        {
          target: 'folder',
          id: w.otherOwn.id,
          every: { count: 1, unit: 'day' },
        },
      ],
    ] as const) {
      const { status } = await w.web(route, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      expect([method, route, status]).toEqual([method, route, 404])
    }
    for (const [route, body, method] of [
      [`/tags/${theirTag}`, { name: 'mine now' }, 'PATCH'],
      [`/posts/${w.ids.p3}/tags`, { tag: theirTag }, 'POST'],
      [`/folders/${w.otherOwn.id}`, { name: 'mine now' }, 'PATCH'],
      ['/updates', { target: { folder: w.otherOwn.id } }, 'POST'],
    ] as const) {
      const { status } = await w.agent(route, body, method)
      expect([route, status]).not.toEqual([route, 200])
    }
    expect(w.read('tags', undefined)).toBe(before)
    // A folder of the admin's cannot name the other's tag or folder.
    for (const query of ['tag:OTHER-TAG-r1', 'folder:"OTHER-FOLDER-r3"'])
      expect(() =>
        createFolder(w.db, w.admin, { name: 'reach', query }),
      ).toThrow(/Unknown tag|No folder/)
    expect(() =>
      updateFolder(w.db, w.admin, w.adminOwn.id, { query: `tag:${theirTag}` }),
    ).toThrow(/Unknown tag/)
    expect(() => renameTag(w.db, w.admin, theirTag, 'x')).toThrow()
    expect(() => deleteTag(w.db, w.admin, theirTag)).toThrow()
    expect(() => addTag(w.db, w.admin, w.ids.p3!, { id: theirTag })).toThrow()
    expect(() =>
      createShare(w.db, { target: 'folder', id: w.otherOwn.id }),
    ).toThrow()
  })

  test('the other user’s web session: their own, and nothing of the admin’s, who answers as nobody', async () => {
    const w = await world()
    const { ids } = w
    const q = encodeURIComponent
    const queries = [
      '',
      `?q=${q('tag:both')}`,
      `?q=${q('-tag:both')}`,
      `?q=${q('folder:"Same name"')}`,
      `?q=${q('lighthouse')}`,
      `?q=${q('note:zebrafinch')}`,
      `?tag=${w.tagOf(w.other, 'both')}`,
      `?folder=${w.otherSame.id}`,
    ]
    for (const route of [
      ...queries.flatMap((s) => [`/collections${s}`, `/collections/count${s}`]),
      '/folders',
      '/tags',
      '/query/suggest?kind=tag',
      '/query/suggest?kind=folder',
      ...Object.values(ids).flatMap((id) => [
        `/collections/${id}`,
        `/collections/${id}/annotation`,
      ]),
    ]) {
      const { status, text } = await w.theirWeb(route)
      expect([route, status]).toEqual([route, 200])
      expect([route, w.leaks(w.other, text)]).toEqual([route, []])
    }
    expect(
      ids_((await w.theirWeb(`/collections?q=${q('tag:both')}`)).text),
    ).toEqual([ids.p2])
    expect(ids_((await w.theirWeb('/collections?q=lighthouse')).text)).toEqual(
      [],
    )
    // They organise their own: a tag, a note, a folder, a rename.
    const tagged = await w.theirWeb(`/collections/${ids.p1}/annotation`, {
      method: 'PATCH',
      body: JSON.stringify({ tag_names: ['mine'], note: 'their own' }),
    })
    expect(tagged.status).toBe(200)
    const made = await w.theirWeb('/folders', {
      method: 'POST',
      body: JSON.stringify({ name: 'Theirs', query: 'tag:mine' }),
    })
    expect(made.status).toBe(200)
    const folder = JSON.parse(made.text) as { id: string; count: number }
    expect(folder.count).toBe(1)
    const mine = w.tagOf(w.other, 'mine')
    expect(
      (
        await w.theirWeb(`/tags/${mine}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: 'mine too' }),
        })
      ).status,
    ).toBe(200)
    // The admin's tag and folder are nobody's to them.
    const adminTag = w.tagOf(w.admin, 'ADMIN-TAG-q1')
    for (const [method, route, body] of [
      ['PATCH', `/tags/${adminTag}`, { name: 'mine now' }],
      ['DELETE', `/tags/${adminTag}`, undefined],
      ['PATCH', `/folders/${w.adminOwn.id}`, { name: 'mine now' }],
      ['DELETE', `/folders/${w.adminOwn.id}`, undefined],
      ['PATCH', `/collections/${ids.p3}/annotation`, { tag_ids: [adminTag] }],
    ] as const) {
      const { status } = await w.theirWeb(route, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      expect([method, route, status]).toEqual([method, route, 404])
    }
    // Deleting their own: the session may.
    for (const route of [`/folders/${folder.id}`, `/tags/${mine}`])
      expect((await w.theirWeb(route, { method: 'DELETE' })).status).toBe(204)
    // The admin's are as they were.
    expect(w.tagOf(w.admin, 'ADMIN-TAG-q1')).toBe(adminTag)
    expect((await w.web(`/folders`)).text.includes('ADMIN-FOLDER-q3')).toBe(
      true,
    )
  })

  test('each one’s writes leave the other’s as they were', async () => {
    const w = await world()
    const { ids } = w
    const annotation = (user: string, id: string) =>
      w.db.$client
        .prepare(
          `SELECT
            (SELECT note FROM notes WHERE user_id = ? AND collection_id = ?) AS note,
            (SELECT group_concat(t.name, ',') FROM collection_tags ct
              JOIN tags t ON t.id = ct.tag_id
              WHERE ct.collection_id = ? AND t.user_id = ?) AS tags`,
        )
        .get(user, id, id, user)
    const before = annotation(w.other, ids.p2!)
    // The admin replaces their tags and note on the item the other tagged.
    updateAnnotation(w.db, w.admin, ids.p2!, {
      tagNames: ['both'],
      note: 'mine',
    })
    updateAnnotation(w.db, w.admin, ids.p2!, { tagIds: [], note: '' })
    expect(annotation(w.other, ids.p2!)).toEqual(before)
    // Renaming into a name the other has: a rename, not a merge into theirs.
    const renamed = renameTag(
      w.db,
      w.admin,
      w.tagOf(w.admin, 'ADMIN-TAG-q1'),
      'OTHER-TAG-r1',
    )
    expect(renamed.merged).toBe(false)
    expect(w.tagOf(w.other, 'OTHER-TAG-r1')).not.toBe(renamed.tag.id)
    // Deleting the admin's `both` leaves the other's tag and folder.
    deleteTag(w.db, w.admin, w.tagOf(w.admin, 'both'))
    expect(annotation(w.other, ids.p2!)).toEqual(before)
    expect(
      w.db.$client
        .prepare('SELECT query FROM folders WHERE id = ?')
        .get(w.otherSame.id),
    ).toEqual({ query: `tag:${w.tagOf(w.other, 'both')}` })
  })

  test('the counts kept for one user never answer the other', async () => {
    const w = await world()
    const q = encodeURIComponent('tag:both OR zebrafinch OR lighthouse')
    for (let i = 0; i < 2; i++) {
      const admins = JSON.parse((await w.web(`/collections/count?q=${q}`)).text)
      const theirs = JSON.parse(
        w.read('search', {
          kind: 'posts',
          params: { q: ['tag:both OR zebrafinch OR lighthouse'] },
          origin: ORIGIN,
        }),
      )
      expect(admins.count).toBe(1)
      expect(theirs.total).toBe(1)
      expect(theirs.items.map((x: { id: string }) => x.id)).toEqual([w.ids.p2])
    }
  })
})

describe('who captured', () => {
  test('a request, its members and its capture are its user’s; who added an item never changes', async () => {
    const w = await world()
    const { db } = w
    const users = (table: string) =>
      db.$client
        .prepare(
          `SELECT user_id AS user, count(*) AS n FROM ${table} GROUP BY 1`,
        )
        .all()
    // So far the admin captured everything.
    for (const table of ['submissions', 'captures'])
      expect(users(table)).toEqual([{ user: w.admin, n: expect.any(Number) }])
    expect(
      db.$client.prepare('SELECT DISTINCT added_by AS user FROM library').all(),
    ).toEqual([{ user: w.admin }])
    // The other user captures a new post (p5) and one in the pool (p2):
    // their requests, and the captures they made, are theirs.
    const made = await capture(w.ctx, { url: post('p5'), userId: w.other })
    const again = await capture(w.ctx, {
      url: post('p2'),
      refetch: true,
      userId: w.other,
    })
    expect([made.userId, again.userId]).toEqual([w.other, w.other])
    const submission = (captureId: string) =>
      db.$client
        .prepare('SELECT id, user_id FROM submissions WHERE capture_id = ?')
        .get(captureId)!
    expect(submission(made.id).user_id).toBe(w.other)
    // What a request expands to is its user's, whatever it names.
    const child = submit(w.ctx, {
      url: post('p4'),
      parentSubmission: submission(made.id).id as string,
      automatic: true,
      refetch: true,
      userId: w.admin,
    })
    await w.ctx.queue.drain()
    expect(submission(child.id).user_id).toBe(w.other)
    // So is an update's every item, and what it captured.
    const update = startUpdate(
      w.ctx,
      { target: 'many', ids: [w.ids.p3!, w.ids.p4!] },
      { userId: w.other },
    )
    await w.ctx.queue.drain()
    const items = db.$client
      .prepare(
        `SELECT s.user_id AS user, c.user_id AS captured FROM submissions s
        JOIN captures c ON c.id = s.capture_id WHERE s.update_id = ?`,
      )
      .all(update)
    expect(items).toEqual([
      { user: w.other, captured: w.other },
      { user: w.other, captured: w.other },
    ])
    const addedBy = (id: string) =>
      db.$client
        .prepare('SELECT added_by FROM library WHERE collection_id = ?')
        .get(id)!.added_by
    expect(addedBy(made.collectionId)).toBe(w.other)
    // p2 was the admin's to add, and stays so; p5 stays the other's.
    expect(addedBy(w.ids.p2!)).toBe(w.admin)
    const byAdmin = await capture(w.ctx, { url: post('p5'), refetch: true })
    expect(byAdmin.userId).toBe(w.admin)
    expect(addedBy(made.collectionId)).toBe(w.other)
  })
})
