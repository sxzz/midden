// Users capture into the shared pool as themselves (docs/design/multi-user.md
// §10.5): what they start is their record, and only theirs to see and act
// on; the admin sees everyone's with `scope=all`, each with who started it,
// and still acts only on their own; what a user brought in is `by:me` to
// them and to nobody else.
import { afterEach, describe, expect, test } from 'vitest'
import { createFolder } from '#library/folders.ts'
import { agentFixture, post, type AgentFixture } from '#testing/agent.ts'
import { addUser } from '#testing/users.ts'
import { adminId } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { createSession } from './sessions.ts'

const WEB = 'https://midden.test/'
const ORIGIN = new URL(WEB).origin

let fixture: AgentFixture | undefined
afterEach(async () => {
  await fixture?.ctx.queue.stop()
  fixture = undefined
})

async function world() {
  fixture = await agentFixture()
  const { ctx } = fixture
  const { db } = ctx
  const admin = adminId(db)
  const user = addUser(db)
  const other = addUser(db, '另一位')
  const api = createApi({ ctx, webAppUrl: WEB })
  const cookies = {
    [admin]: createSession(db, admin),
    [user]: createSession(db, user),
    [other]: createSession(db, other),
  }
  const as =
    (who: string) =>
    async (route: string, method = 'GET', body?: unknown) => {
      const response = await api.request(route, {
        method,
        headers: {
          Cookie: `${SESSION_COOKIE}=${cookies[who]}`,
          Origin: ORIGIN,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const text = await response.text()
      return {
        status: response.status,
        json: text ? JSON.parse(text) : undefined,
      }
    }
  return { ...fixture, db, admin, user, other, as }
}

type Item = { id: string; by?: unknown; update?: { name?: string } }
const ids = (json: { items: Item[] }) => json.items.map((i) => i.id)

describe('a user’s captures', () => {
  test('are theirs: their records alone, the admin’s whole site with scope=all, each with who started it', async () => {
    const w = await world()
    const asUser = w.as(w.user)
    const asAdmin = w.as(w.admin)
    const adminRecords = ids((await asAdmin('/captures')).json)
    expect(adminRecords.length).toBeGreaterThan(4)
    const made = await asUser('/captures', 'POST', { url: post('p6') })
    expect(made.status).toBe(200)
    const record = made.json.record_id as string
    await w.ctx.queue.drain()
    // Their own list is what they started; the admin's is the admin's.
    expect(ids((await asUser('/captures')).json)).toEqual([record])
    expect(ids((await asAdmin('/captures')).json)).toEqual(adminRecords)
    // The site as a whole is the admin's alone to ask for.
    expect((await asUser('/captures?scope=all')).status).toBe(403)
    const all = (await asAdmin('/captures?scope=all')).json as {
      items: Item[]
    }
    expect(ids(all).toSorted()).toEqual([record, ...adminRecords].toSorted())
    expect(all.items.find((i) => i.id === record)!.by).toEqual({
      id: w.user,
      name: '朋友',
    })
    expect(all.items.find((i) => i.id === adminRecords[0])!.by).toEqual({
      id: w.admin,
      name: '管理员',
    })
    // A record of someone else's is none to a user; the admin reads it,
    // with whose it is, but acts only on their own.
    for (const route of [
      `/captures/${adminRecords[0]}`,
      `/captures/${adminRecords[0]}/members`,
    ])
      expect([route, (await asUser(route)).status]).toEqual([route, 404])
    for (const [route, body] of [
      [`/captures/${adminRecords[0]}/retry`, {}],
      [`/captures/${adminRecords[0]}/retry-failed`, {}],
      [`/captures/${adminRecords[0]}/pages`, { op: 'more' }],
      [`/captures/${adminRecords[0]}/stop`, {}],
      [`/updates/${adminRecords[0]}/pause`, {}],
    ] as const)
      expect([route, (await asUser(route, 'POST', body)).status]).toEqual([
        route,
        404,
      ])
    const read = await asAdmin(`/captures/${record}`)
    expect(read.status).toBe(200)
    expect(read.json.by).toEqual({ id: w.user, name: '朋友' })
    expect((await asAdmin(`/captures/${record}`)).json.input).toBe(post('p6'))
    expect(
      (await asAdmin(`/captures/${record}/retry`, 'POST', {})).status,
    ).toBe(404)
    expect((await asUser(`/captures/${record}/retry`, 'POST', {})).status).toBe(
      200,
    )
    // Their own record reads without `by`.
    expect((await asUser(`/captures/${record}`)).json).not.toHaveProperty('by')
    // A capture: theirs when a request of theirs made or joined it.
    const job = made.json.id as string
    expect((await asUser(`/jobs/${job}`)).status).toBe(200)
    expect((await w.as(w.other)(`/jobs/${job}`)).status).toBe(404)
    expect((await asAdmin(`/jobs/${job}`)).status).toBe(200)
    const joined = await w.as(w.other)('/captures', 'POST', {
      url: post('p6'),
    })
    expect(joined.json.id).toBe(job)
    expect((await w.as(w.other)(`/jobs/${job}`)).status).toBe(200)
  })

  test('who brought an item in: theirs is by:me, and stays theirs when others capture it again', async () => {
    const w = await world()
    const asUser = w.as(w.user)
    const asAdmin = w.as(w.admin)
    await asUser('/captures', 'POST', { url: post('p6') })
    await w.ctx.queue.drain()
    await asAdmin('/captures', 'POST', { url: post('p6') })
    await asUser('/captures', 'POST', { url: post('p1') })
    await w.ctx.queue.drain()
    const p6 = w.db.$client
      .prepare(
        `SELECT l.collection_id AS id, l.added_by AS by FROM library l
          JOIN collections c ON c.id = l.collection_id WHERE c.external_id = 'p6'`,
      )
      .get() as { id: string; by: string }
    expect(p6.by).toBe(w.user)
    const listed = async (who: string, q: string) =>
      ids(
        (await w.as(who)(`/collections?q=${encodeURIComponent(q)}`)).json,
      ).toSorted()
    const counted = async (who: string, q: string) =>
      (await w.as(who)(`/collections/count?q=${encodeURIComponent(q)}`)).json
        .count as number
    // In turn, so that no answer is another's kept one.
    for (let i = 0; i < 2; i++) {
      expect(await listed(w.user, 'by:me')).toEqual([p6.id])
      expect(await counted(w.user, 'by:me')).toBe(1)
      expect(await listed(w.admin, 'by:me')).not.toContain(p6.id)
      expect(await counted(w.admin, 'by:me')).toBe(
        (await listed(w.admin, '')).length - 1,
      )
      expect(await listed(w.other, 'by:me')).toEqual([])
      expect(await counted(w.other, 'by:me')).toBe(0)
      expect(await listed(w.user, '-by:me')).not.toContain(p6.id)
      expect(await listed(w.admin, '-by:me')).toEqual([p6.id])
    }
    // Who brought it in, and who captured each version, by nickname now.
    expect((await asAdmin(`/collections/${p6.id}`)).json.added_by).toEqual({
      id: w.user,
      name: '朋友',
    })
    expect(
      (await asUser(`/collections/${p6.id}/history`)).json.items.map(
        (p: { by: unknown }) => p.by,
      ),
    ).toContainEqual({ id: w.user, name: '朋友' })
    // What the fixture saved is the admin's.
    expect((await asAdmin(`/collections/${w.ids.p1}`)).json.added_by).toEqual({
      id: w.admin,
      name: '管理员',
    })
    // The agent API reads it alike, for the token's user.
    const token = (
      await asUser('/tokens', 'POST', {
        label: 'script',
        permission: 'ro',
        expires_at: null,
      })
    ).json.secret as string
    const found = await w.call(`/posts?q=${encodeURIComponent('by:me')}`, {
      token,
    })
    expect(found.json.items.map((i: { id: string }) => i.id)).toEqual([p6.id])
  })

  test('updates: their own; a folder of theirs is unnamed in the admin’s view; a collection shows only their own update', async () => {
    const w = await world()
    const asUser = w.as(w.user)
    const asAdmin = w.as(w.admin)
    const folder = createFolder(w.db, w.user, {
      name: 'MY-FOLDER-x1',
      query: 'cat',
    })
    const started = await asUser('/updates', 'POST', {
      target: { target: 'folder', id: folder.id },
    })
    expect(started.status).toBe(200)
    expect(started.json.update.name).toBe('MY-FOLDER-x1')
    const id = started.json.id as string
    await w.ctx.queue.drain()
    expect(
      (await asUser('/captures')).json.items.find((i: Item) => i.id === id)
        .update.name,
    ).toBe('MY-FOLDER-x1')
    const theirs = (await asAdmin('/captures?scope=all')).json.items.find(
      (i: Item) => i.id === id,
    )
    expect(theirs.update).not.toHaveProperty('name')
    expect(
      JSON.stringify((await asAdmin('/captures?scope=all')).json),
    ).not.toContain('MY-FOLDER-x1')
    expect((await asAdmin(`/captures/${id}`)).json.update).not.toHaveProperty(
      'name',
    )
    // Whose update a collection's page shows: one's own. (Their folder
    // holds the cats; this post is none.)
    const p1 = w.ids.p3!
    const one = await asAdmin('/updates', 'POST', {
      target: { target: 'collection', id: p1 },
    })
    expect((await asAdmin(`/collections/${p1}/update`)).json.record.id).toBe(
      one.json.id,
    )
    expect((await asUser(`/collections/${p1}/update`)).json).not.toHaveProperty(
      'record',
    )
    // Pausing, resuming, continuing someone else's: none to them.
    for (const op of ['pause', 'resume'])
      expect(
        (await asUser(`/updates/${one.json.id}/${op}`, 'POST', {})).status,
      ).toBe(404)
    expect(
      (
        await asUser(`/updates/${one.json.id}/continue`, 'POST', {
          collection_id: p1,
        })
      ).status,
    ).toBe(404)
  })
})

describe('a user’s watches', () => {
  test('are theirs; the admin lists everyone’s with scope=all, unnamed folders and whose, and pauses, changes or deletes any', async () => {
    const w = await world()
    const asUser = w.as(w.user)
    const asAdmin = w.as(w.admin)
    const account = w.ids['7']!
    const folder = createFolder(w.db, w.user, {
      name: 'THEIR-FOLDER-y2',
      query: 'cat',
    })
    const daily = { count: 1, unit: 'day' }
    const theirs = await asUser('/watches', 'PUT', {
      target: 'collection',
      id: account,
      every: daily,
    })
    expect(theirs.status).toBe(200)
    const theirFolder = await asUser('/watches', 'PUT', {
      target: 'folder',
      id: folder.id,
      every: daily,
    })
    expect(
      (
        await asUser('/watches', 'PUT', {
          target: 'collection',
          id: account,
          every: { count: 10, unit: 'minute' },
        })
      ).json,
    ).toEqual({ error: '间隔最短 1 小时' })
    const mine = await asAdmin('/watches', 'PUT', {
      target: 'collection',
      id: account,
      every: { count: 10, unit: 'minute' },
    })
    expect(mine.status).toBe(200)
    expect(mine.json.id).not.toBe(theirs.json.id)
    // Their list: their own, and how many they may have.
    const listed = (await asUser('/watches')).json
    expect(listed.items.map((i: Item) => i.id).toSorted()).toEqual(
      [theirs.json.id, theirFolder.json.id].toSorted(),
    )
    expect(listed.limit).toEqual({ max: 20, used: 2 })
    expect((await asAdmin('/watches')).json).toEqual({
      items: [expect.objectContaining({ id: mine.json.id })],
    })
    expect((await asUser('/watches?scope=all')).status).toBe(403)
    const all = (await asAdmin('/watches?scope=all')).json.items as (Item & {
      target: string
    })[]
    expect(all).toHaveLength(3)
    const folderWatch = all.find((i) => i.id === theirFolder.json.id)!
    expect(folderWatch.by).toEqual({ id: w.user, name: '朋友' })
    expect(folderWatch).not.toHaveProperty('name')
    expect(JSON.stringify(all)).not.toContain('THEIR-FOLDER-y2')
    expect(all.find((i) => i.id === mine.json.id)).not.toHaveProperty('by')
    // Another's watch is none to a user; the admin manages anyone's.
    for (const [method, body] of [
      ['PATCH', { enabled: false }],
      ['DELETE', undefined],
    ] as const)
      expect(
        (await asUser(`/watches/${mine.json.id}`, method, body)).status,
      ).toBe(404)
    const paused = await asAdmin(`/watches/${theirs.json.id}`, 'PATCH', {
      enabled: false,
    })
    expect(paused.json).toMatchObject({ enabled: false, by: { id: w.user } })
    expect(
      (await asAdmin(`/watches/${theirFolder.json.id}`, 'DELETE')).status,
    ).toBe(204)
    expect((await asUser('/watches')).json.limit).toEqual({ max: 20, used: 1 })
    // Their own they delete with their session.
    expect((await asUser(`/watches/${theirs.json.id}`, 'DELETE')).status).toBe(
      204,
    )
  })
})

describe('the background jobs', () => {
  test('say whom they are for: the admin’s page counts them by user', async () => {
    const w = await world()
    await w.ctx.queue.stop()
    await w.as(w.user)('/captures', 'POST', { url: post('p6') })
    expect(
      w.db.$client
        .prepare('SELECT type FROM jobs WHERE user_id = ?')
        .all(w.user),
    ).toEqual([{ type: 'capture' }])
    // Background work the fixture left is maintenance's, nobody's.
    const view = (await w.as(w.admin)('/queue')).json
    expect(view.initiators).toContainEqual({
      by: { id: w.user, name: '朋友' },
      waiting: 1,
      running: 0,
      paused: 0,
    })
    expect(
      view.initiators.every(
        (i: { by: { id: string } | null }) =>
          i.by === null || i.by.id === w.user,
      ),
    ).toBe(true)
    expect((await w.as(w.user)('/queue')).status).toBe(403)
    // Their token's agent API counts theirs; the other user's, none.
    const backlog = async (who: string) => {
      const token = (
        await w.as(who)('/tokens', 'POST', {
          label: 'script',
          permission: 'ro',
          expires_at: null,
        })
      ).json.secret as string
      return (await w.call('/jobs', { token })).json.backlog
    }
    expect(await backlog(w.user)).toEqual([
      { type: 'capture', waiting: 1, running: 0, paused: 0 },
    ])
    expect(await backlog(w.other)).toEqual([])
  })
})
