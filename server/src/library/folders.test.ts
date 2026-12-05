import { readdirSync, readFileSync } from 'node:fs'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { isAppError } from '#errors.ts'
import {
  capture,
  countedFolder,
  countedFolders,
  entity,
  graph,
  libraryContext,
} from '#testing/library.ts'
import { migratedBefore } from '#testing/migrations.ts'
import { adminPrincipal } from '#testing/principals.ts'
import { adminId } from '#users/users.ts'
import { listTags, updateAnnotation } from './annotations.ts'
import { filterCounts } from './counts.ts'
import { deleteCollection } from './delete.ts'
import { parseFilterQuery } from './filter-query.ts'
import { createFolder, deleteFolder, updateFolder } from './folders.ts'
import { listCollections } from './list.ts'
import type { CaptureContext } from '#capture/context.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup() {
  const made = libraryContext((req) => ({
    text: `post ${req.externalId}`,
    graph: graph(
      [
        entity('root', 'fake.post', req.externalId),
        entity(
          'author',
          'fake.profile',
          req.externalId.startsWith('a') ? 'alice' : 'bob',
        ),
      ],
      ['root', 'authored_by', 'author'],
    ),
  }))
  ctx = made.ctx
  return made.ctx
}

const post = (id: string) => `https://fake.test/p/${id}`

/** Every page the list shows for a query string. */
function listed(c: CaptureContext, query: string) {
  const { filter } = parseFilterQuery(query)
  let total = 0
  let cursor: string | undefined
  do {
    const page = listCollections(c, filter, cursor)
    total += page.items.length
    cursor = page.next_cursor
  } while (cursor)
  return total
}

function fails(run: () => unknown, kind: string, message?: string) {
  try {
    run()
  } catch (error) {
    expect(isAppError(error)).toBe(true)
    expect(error).toMatchObject({ kind, ...(message ? { message } : {}) })
    return
  }
  throw new Error('expected an error')
}

describe('folders', () => {
  test('count what the list shows under their filter, live', async () => {
    const c = setup()
    const a1 = (await capture(c, post('a1'))).collectionId
    await capture(c, post('a2'))
    await capture(c, post('b1'))
    const tag = updateAnnotation(c.db, adminId(c.db), a1, { tagNames: ['读'] })
      .tags[0]!
    const queries = [
      '',
      'entity_type=fake.post',
      'q=a1',
      `tag=${tag.id}`,
      'author=fake/fake.profile/alice',
      'author=fake/fake.profile/alice&author=fake/fake.profile/bob',
      'media_type=video',
      `related_to=${a1}`,
    ]
    for (const [i, filter] of queries.entries())
      createFolder(c.db, adminId(c.db), { name: `f${i}`, filter })
    const counts = async () =>
      (await countedFolders(c.db)).map((folder) => folder.count)
    expect(await counts()).toEqual(queries.map((q) => listed(c, q)))
    expect(await counts()).toEqual([3, 3, 1, 1, 2, 3, 0, 0])
    expect((await countedFolders(c.db))[0]!.types).toEqual({ 'fake.post': 3 })
    expect((await countedFolders(c.db))[6]!.types).toEqual({})

    // New saves and deletions show up without touching the folders.
    const a3 = (await capture(c, post('a3'))).collectionId
    expect(await counts()).toEqual([4, 4, 1, 1, 3, 4, 0, 0])
    deleteCollection(c.db, a3)
    expect(await counts()).toEqual([3, 3, 1, 1, 2, 3, 0, 0])
  })

  test('count again only when the library changed, not when anything is written', async () => {
    const c = setup()
    const a1 = (await capture(c, post('a1'))).collectionId
    await capture(c, post('b1'))
    const version = () =>
      (
        c.db.$client
          .prepare('SELECT n FROM library_version WHERE id = 1')
          .get() as { n: number }
      ).n
    const first = filterCounts(c.db, 'entity_type=fake.post')
    const v0 = version()
    // Jobs, observation times and sizes select nothing.
    c.queue.enqueue(c.db, 'finalize', 'x', { delayMs: 60_000 })
    c.db.$client.exec(
      `UPDATE catalog SET observed_at = observed_at + 1, storage_bytes = 7`,
    )
    expect(version()).toBe(v0)
    expect(filterCounts(c.db, 'entity_type=fake.post')).toBe(first)
    // A note does (the admin's searches read notes), as do a tag, a save
    // and a deletion.
    updateAnnotation(c.db, adminId(c.db), a1, { note: 'a note' })
    expect(version()).toBeGreaterThan(v0)
    const tag = updateAnnotation(c.db, adminId(c.db), a1, { tagNames: ['读'] })
      .tags[0]!
    expect(version()).toBeGreaterThan(v0 + 1)
    expect(filterCounts(c.db, `tag=${tag.id}`).count).toBe(1)
    const v1 = version()
    const a2 = (await capture(c, post('a2'))).collectionId
    expect(version()).toBeGreaterThan(v1)
    expect(filterCounts(c.db, 'entity_type=fake.post').count).toBe(3)
    const v2 = version()
    deleteCollection(c.db, a2)
    expect(version()).toBeGreaterThan(v2)
    expect(filterCounts(c.db, 'entity_type=fake.post').count).toBe(2)
  })

  test('count together what the list shows, filter by filter, in every pass', async () => {
    const c = setup()
    const a1 = (await capture(c, post('a1'))).collectionId
    await capture(c, post('a2'))
    await capture(c, post('b1'))
    const tag = updateAnnotation(c.db, adminId(c.db), a1, { tagNames: ['读'] })
      .tags[0]!
    // More than one pass of the shared count takes, with the kinds that
    // are counted alone among them and a filter twice.
    const queries = [
      'visibility=public',
      'visibility=private',
      'entity_type=fake.post,fake.profile',
      'media_type=text',
      'media_type=image',
      'sensitive=contains',
      'sensitive=none',
      'post_type=post',
      'post_type=repost',
      'saved_within=1d',
      `not_tag=${tag.id}`,
      `tag=${tag.id}&not_tag=${tag.id}x`,
      'q=post',
      `tag=${tag.id}`,
      'author=fake/fake.profile/bob',
      'visibility=public',
    ].filter((q) => {
      try {
        listed(c, q)
        return true
      } catch {
        return false
      }
    })
    expect(queries.length).toBeGreaterThan(10)
    for (const [i, filter] of queries.entries())
      createFolder(c.db, adminId(c.db), { name: `f${i}`, filter })
    const folders = await countedFolders(c.db)
    expect(folders.map((folder) => folder.count)).toEqual(
      queries.map((q) => listed(c, q)),
    )
    for (const folder of folders)
      expect({ count: folder.count, types: folder.types }).toEqual(
        filterCounts(c.db, folder.filter!),
      )
  })

  test('store the filter in one canonical form', () => {
    const c = setup()
    const folder = createFolder(c.db, adminId(c.db), {
      name: '  合集  ',
      filter:
        'sort=saved&q=&layout=album&cursor=abc&entity_type=fake.post&author=fake/u/2&author=fake/u/1&order=asc',
    })
    // A folder shows posts and accounts in tabs: its entity types name
    // platforms, with both kinds of each.
    expect(folder).toMatchObject({
      name: '合集',
      filter:
        'author=fake%2Fu%2F1&author=fake%2Fu%2F2&entity_type=fake.post%2Cfake.profile&order=asc&sort=saved',
      // Counted by whoever made it, or by the worker.
      count: null,
      stale: true,
    })
    expect(
      updateFolder(c.db, adminId(c.db), folder.id, {
        filter: '?entity_type=x.profile,fake.post',
      }),
    ).toMatchObject({
      name: '合集',
      filter: 'entity_type=fake.post%2Cfake.profile%2Cx.post%2Cx.profile',
    })
  })

  test('never keep posts or accounts in a folder’s query', async () => {
    const c = setup()
    const saved = (await capture(c, post('a1'))).collectionId
    const tag = updateAnnotation(c.db, adminId(c.db), saved, {
      tagNames: ['读'],
    }).tags[0]!
    // Every way the language says the kind, on each way a folder is saved:
    // its query, a list filter's `q`, and a change to either.
    const cases: [string, string][] = [
      ['type:post', ''],
      ['type:profile cat', 'cat'],
      ['-type:post cat', 'cat'],
      ['type:account type:"POST" cat', 'cat'],
      ['cat (type:post OR tag:读)', `cat tag:${tag.id}`],
      ['(type:post OR type:profile) platform:x', 'platform:x'],
      ['(type:post cat) OR dog', 'cat OR dog'],
      ['-(type:post cat) dog', '-cat dog'],
    ]
    for (const [i, [text, kept]] of cases.entries()) {
      const made = createFolder(c.db, adminId(c.db), {
        name: `q${i}`,
        query: text,
      })
      expect(made.query).toBe(kept.replace(tag.id, '读'))
      const row = c.db.$client
        .prepare('SELECT query FROM folders WHERE id = ?')
        .get(made.id) as { query: string }
      expect(row.query).toBe(kept)
      const filtered = createFolder(c.db, adminId(c.db), {
        name: `f${i}`,
        filter: `q=${encodeURIComponent(text)}&entity_type=x.profile`,
      })
      expect(filtered.query).not.toMatch(/type:/)
      expect(
        updateFolder(c.db, adminId(c.db), filtered.id, {
          query: `${text} lang:ja`,
        }).query,
      ).not.toMatch(/type:/)
    }
    // As the list's filter says it: platforms, never one kind.
    const posts = createFolder(c.db, adminId(c.db), {
      name: 'posts',
      filter: 'q=type%3Apost&entity_type=x.post',
    })
    expect(posts).toMatchObject({
      query: 'platform:x',
      filter: 'entity_type=x.post%2Cx.profile',
    })
  })

  test('the migration leaves the kind out of saved filters', () => {
    const db = migratedBefore('folder_kindless_filters')
    const before = [
      'entity_type=x.post%2Cinstagram.post',
      'author=a&entity_type=x.profile%2Cinstagram.profile&q=b',
      'entity_type=x.profile&tag=t',
      'entity_type=instagram.post',
      'entity_type=instagram.post%2Cinstagram.profile&q=a',
      'q=x.post',
      '',
    ]
    const insert = db.$client.prepare(
      `INSERT INTO folders (id, name, filter, created_at, updated_at)
        VALUES (?, ?, ?, 0, 0)`,
    )
    for (const [i, filter] of before.entries())
      insert.run(`00000000-0000-7000-8000-00000000000${i}`, `f${i}`, filter)
    const folder = new URL('../../drizzle/', import.meta.url)
    const name = readdirSync(folder).find((n) =>
      n.endsWith('_folder_kindless_filters'),
    )
    db.$client.exec(
      readFileSync(new URL(`${name}/migration.sql`, folder), 'utf8'),
    )
    const after = db.$client
      .prepare('SELECT filter FROM folders ORDER BY id')
      .all()
      .map((row) => row.filter as string)
    expect(after).toEqual([
      '',
      'author=a&q=b',
      'entity_type=x.post%2Cx.profile&tag=t',
      'entity_type=instagram.post%2Cinstagram.profile',
      'entity_type=instagram.post%2Cinstagram.profile&q=a',
      'q=x.post',
      '',
    ])
    // As a folder saves them now.
    for (const filter of after)
      expect(parseFilterQuery(filter).canonical).toBe(filter)
  })

  test('count a relative save date by the day it is counted on', async () => {
    const c = setup()
    await capture(c, post('a1'))
    const filter = 'saved_within=1d&tz=Asia%2FShanghai'
    const today = createFolder(c.db, adminId(c.db), { name: '今天', filter })
    expect(await countedFolder(c.db, today.id)).toMatchObject({
      filter,
      count: 1,
      types: { 'fake.post': 1 },
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // Nothing was written, yet a later day selects nothing.
      vi.setSystemTime(Date.now() + 2 * 86_400_000)
      expect(filterCounts(c.db, filter).count).toBe(0)
      expect((await countedFolders(c.db))[0]!.count).toBe(0)
      expect(filterCounts(c.db, 'saved_within=3d&tz=Asia/Shanghai')).toEqual({
        count: 1,
        types: { 'fake.post': 1 },
      })
    } finally {
      vi.useRealTimers()
    }
    // A zone only belongs to a relative date.
    expect(
      updateFolder(c.db, adminId(c.db), (await countedFolders(c.db))[0]!.id, {
        filter: 'tz=UTC&q=a&saved_within=',
      }).filter,
    ).toBe('q=a')
  })

  test('saved from a list filter, whose q is a query', () => {
    const c = setup()
    const folder = createFolder(c.db, adminId(c.db), {
      name: 'q',
      filter: 'q=cat+OR+-dog&media_type=image&sort=saved',
    })
    expect(folder.query).toBe('(cat OR -dog) has:image')
    expect(folder.sort).toBe('saved')
    expect(folder.filter).toBeNull()
    const words = createFolder(c.db, adminId(c.db), {
      name: 'w',
      filter: 'q=cat+%22OR%22',
    })
    expect(words.query).toBe('cat "OR"')
    expect(words.filter).toBe('q=cat+%22OR%22')
    expect(() =>
      createFolder(c.db, adminId(c.db), { name: 'bad', filter: 'q=(cat' }),
    ).toThrow(/never closed/)
  })

  test('a sort: in its query is its order, kept apart', () => {
    const c = setup()
    const filtered = createFolder(c.db, adminId(c.db), {
      name: 'f',
      filter: 'q=cat+sort%3Apublished-asc&sort=saved&order=desc',
    })
    expect(filtered).toMatchObject({
      query: 'cat',
      sort: 'published',
      order: 'asc',
    })
    const queried = createFolder(c.db, adminId(c.db), {
      name: 'q',
      query: 'sort:storage has:image',
    })
    expect(queried).toMatchObject({ query: 'has:image', sort: 'storage' })
    expect(queried.order ?? '').toBe('')
    // Only the order: no query left.
    const edited = updateFolder(c.db, adminId(c.db), queried.id, {
      query: 'sort:updated-asc',
    })
    expect(edited).toMatchObject({ query: '', sort: 'updated', order: 'asc' })
    // Malformed, as anywhere.
    for (const query of ['a OR sort:saved', 'sort:saved sort:updated'])
      expect(() =>
        createFolder(c.db, adminId(c.db), { name: query, query }),
      ).toThrow()
  })

  test('reject what the list rejects, and bad names', () => {
    const c = setup()
    for (const filter of [
      'sort=nonsense',
      'tag=a&tag=b',
      'tag=not-a-uuid',
      'saved_from=yesterday',
      'saved_from=2026-02-01T00:00:00Z&saved_before=2026-01-01T00:00:00Z',
      'saved_within=7',
      'saved_within=7d&tz=Nowhere%2FCity',
      'saved_within=7d&saved_from=2026-01-01T00:00:00Z',
      'media_type=audio',
      'x'.repeat(20_000),
    ])
      fails(
        () => createFolder(c.db, adminId(c.db), { name: 'f', filter }),
        'invalid_filter',
      )
    for (const name of ['', ' '.repeat(3), 'x'.repeat(65), 'a\0b'])
      fails(
        () => createFolder(c.db, adminId(c.db), { name, filter: '' }),
        'invalid_folder',
        '收藏夹名称不能为空，最多 64 字',
      )
    const first = createFolder(c.db, adminId(c.db), { name: '甲', filter: '' })
    const second = createFolder(c.db, adminId(c.db), { name: '乙', filter: '' })
    fails(
      () => createFolder(c.db, adminId(c.db), { name: ' 甲', filter: '' }),
      'conflict',
      '已有同名的收藏夹',
    )
    fails(
      () => updateFolder(c.db, adminId(c.db), second.id, { name: '甲' }),
      'conflict',
    )
    // Keeping its own name is no conflict.
    expect(
      updateFolder(c.db, adminId(c.db), first.id, { name: '甲' }).name,
    ).toBe('甲')
    fails(
      () => updateFolder(c.db, adminId(c.db), first.id, { filter: 'order=up' }),
      'invalid_filter',
    )
    expect(
      updateFolder(c.db, adminId(c.db), first.id, { name: '丙' }),
    ).toMatchObject({
      name: '丙',
      filter: '',
    })
    const missing = '00000000-0000-7000-8000-000000000000'
    fails(
      () => updateFolder(c.db, adminId(c.db), missing, { name: '丁' }),
      'not_found',
    )
    fails(() => deleteFolder(c.db, adminId(c.db), missing), 'not_found')
  })

  test('keep the tag they filter on while nothing carries it', async () => {
    const c = setup()
    const a1 = (await capture(c, post('a1'))).collectionId
    const kept = updateAnnotation(c.db, adminId(c.db), a1, {
      tagNames: ['kept'],
    }).tags[0]!
    const folder = createFolder(c.db, adminId(c.db), {
      name: 'f',
      filter: `tag=${kept.id}`,
    })
    updateAnnotation(c.db, adminId(c.db), a1, { tagIds: [] })
    expect(listTags({ db: c.db, principal: adminPrincipal(c.db) })).toEqual([
      kept,
    ])
    expect((await countedFolders(c.db))[0]!.count).toBe(0)
    updateAnnotation(c.db, adminId(c.db), a1, { tagIds: [kept.id] })
    expect((await countedFolders(c.db))[0]!.count).toBe(1)

    updateAnnotation(c.db, adminId(c.db), a1, { tagIds: [] })
    updateFolder(c.db, adminId(c.db), folder.id, { filter: '' })
    expect(listTags({ db: c.db, principal: adminPrincipal(c.db) })).toEqual([])

    const other = updateAnnotation(c.db, adminId(c.db), a1, {
      tagNames: ['other'],
    }).tags[0]!
    updateFolder(c.db, adminId(c.db), folder.id, { filter: `tag=${other.id}` })
    updateAnnotation(c.db, adminId(c.db), a1, { tagIds: [] })
    expect(listTags({ db: c.db, principal: adminPrincipal(c.db) })).toEqual([
      other,
    ])
    deleteFolder(c.db, adminId(c.db), folder.id)
    expect(listTags({ db: c.db, principal: adminPrincipal(c.db) })).toEqual([])
    expect(await countedFolders(c.db)).toEqual([])
  })
})
