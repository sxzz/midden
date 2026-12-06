import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { storedPayload } from '#capture/graph-skeleton.ts'
import { createApi } from '#http/app.ts'
import { createSession, SESSION_COOKIE, SESSION_TTL } from '#http/sessions.ts'
import { checkSearchIndexes, intact } from '#library/search-index.ts'
import { softAuthenticator } from '#testing/authenticator.ts'
import { testContext } from '#testing/context.ts'
import { insertRow, migratedBefore, migrateRest } from '#testing/migrations.ts'
import { openDatabase, type Database } from './client.ts'
import type { Payload } from '#capture/payload.ts'
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server'

const columns = (db: Database, table: string) =>
  db.$client
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .all(table)
    .map((row) => row.name)

const indexes = (db: Database, table: string) =>
  db.$client
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`,
    )
    .all(table)
    .map((row) => row.name)

describe('raw_response_bodies', () => {
  test('a fresh database keeps bodies in their own table', () => {
    const db = openDatabase(':memory:')
    expect(columns(db, 'source_responses')).not.toContain('body')
    expect(columns(db, 'source_responses')).not.toContain('remote_at')
    expect(columns(db, 'source_response_bodies')).toEqual([
      'response_id',
      'body',
    ])
    expect(indexes(db, 'source_responses')).toEqual([
      'source_responses_pack',
      'source_responses_position',
      'source_responses_sha256',
      'source_responses_size',
    ])
  })

  test('a database shaped like production keeps only the bodies still here', () => {
    const db = migratedBefore('raw_response_bodies')
    insertRow(db, 'collections', { id: 'c1' })
    insertRow(db, 'captures', { id: 'k1', collection_id: 'c1' })
    // Stored in the bucket: cleared, and moved past the others.
    const stored = Array.from({ length: 50 }, (_, i) => `s${i}`)
    for (const [i, id] of stored.entries())
      insertRow(db, 'source_responses', {
        id,
        capture_id: 'k1',
        position: i,
        body: Buffer.alloc(0),
        sha256: `sha-${id}`,
        size: 1000 + i,
        created_at: 1,
        remote_at: 2,
      })
    // Still here: one waiting for the upload, one found corrupt.
    for (const [i, id] of ['l1', 'l2'].entries())
      insertRow(db, 'source_responses', {
        id,
        capture_id: 'k1',
        position: 100 + i,
        body: Buffer.from(`body ${id}`),
        sha256: `sha-${id}`,
        size: 7,
        created_at: 1,
        remote_at: null,
      })
    insertRow(db, 'raw_upload_failures', {
      response_id: 'l2',
      failures: 1,
      retry_at: null,
      error: 'hash',
    })
    const before = db.$client
      .prepare('SELECT id, sha256, size FROM source_responses ORDER BY id')
      .all()

    migrateRest(db)

    expect(
      db.$client
        .prepare('SELECT id, sha256, size FROM source_responses ORDER BY id')
        .all(),
    ).toEqual(before)
    expect(
      db.$client
        .prepare(
          'SELECT response_id, CAST(body AS TEXT) AS body FROM source_response_bodies ORDER BY response_id',
        )
        .all(),
    ).toEqual([
      { response_id: 'l1', body: 'body l1' },
      { response_id: 'l2', body: 'body l2' },
    ])
    // Dropping the columns cascades nothing.
    expect(
      db.$client.prepare('SELECT response_id FROM raw_upload_failures').all(),
    ).toEqual([{ response_id: 'l2' }])
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.$client.prepare('PRAGMA integrity_check').get()).toEqual({
      integrity_check: 'ok',
    })
  })
})

describe('raw_packs', () => {
  test('rows keep their bodies where they are, and per-capture upload jobs go', () => {
    const db = migratedBefore('raw_packs')
    insertRow(db, 'collections', { id: 'c1' })
    insertRow(db, 'captures', { id: 'k1', collection_id: 'c1' })
    insertRow(db, 'source_responses', {
      id: 's1',
      capture_id: 'k1',
      position: 0,
      sha256: 'a'.repeat(64),
      size: 10,
      created_at: 1,
    })
    const jobs: [string, string, string][] = [
      ['raw-upload', 'k1', 'raw'],
      ['upload', 'blob-1', 'upload'],
    ]
    for (const [i, [type, ref, queue]] of jobs.entries())
      insertRow(db, 'jobs', { id: i + 1, type, ref, queue })

    migrateRest(db)

    expect(
      db.$client
        .prepare(
          'SELECT id, pack_id, pack_offset, pack_length FROM source_responses',
        )
        .all(),
    ).toEqual([
      { id: 's1', pack_id: null, pack_offset: null, pack_length: null },
    ])
    expect(db.$client.prepare('SELECT type FROM jobs').all()).toEqual([
      { type: 'upload' },
    ])
    expect(columns(db, 'raw_packs')).toContain('entry_bytes')
    expect(columns(db, 'raw_pack_dirty')).toEqual([
      'pack_id',
      'removed',
      'since',
    ])
  })
})

describe('catalog_id', () => {
  /** The collections an index finds for a query: by the rowid, before and after. */
  const find = (db: Database, index: string, query: string) =>
    db.$client
      .prepare(
        `SELECT k.collection_id AS id FROM ${index} f JOIN catalog k ON k.rowid = f.rowid
          WHERE ${index} MATCH ? ORDER BY 1`,
      )
      .all(query)
      .map((row) => row.id)

  test('a fresh database keys the catalog by an INTEGER PRIMARY KEY', () => {
    const db = openDatabase(':memory:')
    expect(
      db.$client
        .prepare(
          `SELECT name, type, pk FROM pragma_table_info('catalog') WHERE pk > 0`,
        )
        .all(),
    ).toEqual([{ name: 'id', type: 'INTEGER', pk: 1 }])
  })

  test('rows keep their rowids as ids, so the search indexes stay as they are', () => {
    const db = migratedBefore('catalog_id')
    const add = (id: string, text: string) => {
      insertRow(db, 'collections', { id, external_id: id })
      insertRow(db, 'catalog', { collection_id: id, search_text: text })
    }
    for (let i = 1; i <= 20; i++)
      add(
        `c${String(i).padStart(2, '0')}`,
        `post number ${i} ${i % 2 ? '猫咪' : '小狗'}`,
      )
    // Gaps, as deletions leave them.
    db.$client.exec(
      `DELETE FROM catalog WHERE collection_id IN ('c03', 'c06', 'c09', 'c12')`,
    )
    const keys = db.$client
      .prepare('SELECT rowid AS id, collection_id FROM catalog ORDER BY rowid')
      .all()
    const cats = find(db, 'catalog_cjk', '"猫咪"')
    const numbers = find(db, 'catalog_fts', '"number 1"')
    expect(cats).toHaveLength(8)

    migrateRest(db)

    expect(
      db.$client
        .prepare('SELECT id, collection_id FROM catalog ORDER BY id')
        .all(),
    ).toEqual(keys)
    expect(find(db, 'catalog_cjk', '"猫咪"')).toEqual(cats)
    expect(find(db, 'catalog_fts', '"number 1"')).toEqual(numbers)
    expect(checkSearchIndexes(db).every(intact)).toBe(true)

    // The triggers follow the new key.
    add('c21', 'brand new')
    expect(find(db, 'catalog_fts', '"brand new"')).toEqual(['c21'])
    db.$client.exec(
      `UPDATE catalog SET search_text = 'renamed' WHERE collection_id = 'c21'`,
    )
    expect(find(db, 'catalog_fts', '"brand new"')).toEqual([])
    expect(find(db, 'catalog_fts', '"renamed"')).toEqual(['c21'])
    db.$client.exec(`DELETE FROM catalog WHERE collection_id = 'c21'`)
    expect(find(db, 'catalog_fts', '"renamed"')).toEqual([])
    expect(checkSearchIndexes(db).every(intact)).toBe(true)
    expect(db.$client.prepare('PRAGMA integrity_check').get()).toEqual({
      integrity_check: 'ok',
    })
  })
})

describe('watches', () => {
  test('queued maintenance work moves to the rank below watch runs', () => {
    const db = migratedBefore('watches')
    const jobs: [string, number][] = [
      ['capture', 0],
      ['capture', 1],
      ['capture', 2],
      ['upload', 4],
      ['upload', 5],
      ['upload', 6],
    ]
    for (const [i, [type, priority]] of jobs.entries())
      insertRow(db, 'jobs', { id: i + 1, type, ref: `r${i}`, priority })
    insertRow(db, 'updates', { id: 'u1', collection_ids: '[]', options: '{}' })

    migrateRest(db)

    expect(
      db.$client
        .prepare('SELECT type, priority FROM jobs ORDER BY id')
        .all()
        .map((row) => [row.type, row.priority]),
    ).toEqual([
      ['capture', 0],
      ['capture', 1],
      ['capture', 3],
      // Only thumbnail renders had a priority of their own; they are gone.
      ['upload', 4],
      ['upload', 5],
      ['upload', 6],
    ])
    // Updates so far were all started by hand.
    expect(
      db.$client.prepare('SELECT origin, watch_id FROM updates').all(),
    ).toEqual([{ origin: 'manual', watch_id: null }])
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

describe('watch_intervals', () => {
  test('the fixed choices become a number and a unit, keeping their slots and runs', () => {
    const db = migratedBefore('watch_intervals')
    insertRow(db, 'folders', { id: 'f1', name: 'a', filter: '' })
    insertRow(db, 'folders', { id: 'f2', name: 'b', filter: '' })
    insertRow(db, 'folders', { id: 'f3', name: 'c', filter: '' })
    for (const [id, folder, frequency] of [
      ['w1', 'f1', '6h'],
      ['w2', 'f2', 'daily'],
      ['w3', 'f3', 'weekly'],
    ])
      insertRow(db, 'watches', {
        id,
        folder_id: folder,
        frequency,
        options: '{}',
        enabled: 1,
        next_run_at: 5000,
        error: '',
        created_at: 1234,
      })
    insertRow(db, 'updates', {
      id: 'u1',
      collection_ids: '[]',
      options: '{}',
      origin: 'watch',
      watch_id: 'w2',
    })

    migrateRest(db)

    expect(
      db.$client
        .prepare(
          'SELECT id, every_count, every_unit, time_zone, anchor_at, next_run_at FROM watches ORDER BY id',
        )
        .all(),
    ).toEqual(
      [
        ['w1', 6, 'hour'],
        ['w2', 1, 'day'],
        ['w3', 1, 'week'],
      ].map(([id, count, unit]) => ({
        id,
        every_count: count,
        every_unit: unit,
        time_zone: 'UTC',
        anchor_at: 1234,
        next_run_at: 5000,
      })),
    )
    expect(columns(db, 'watches')).not.toContain('frequency')
    // The run still names its watch.
    expect(db.$client.prepare('SELECT watch_id FROM updates').all()).toEqual([
      { watch_id: 'w2' },
    ])
    expect(indexes(db, 'watches')).toEqual([
      'watches_collection',
      'watches_due',
      'watches_folder',
    ])
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

describe('platform_thumbnails', () => {
  test('renders still queued and the pause of their type go', () => {
    const db = migratedBefore('platform_thumbnails')
    const jobs: [string, string][] = [
      ['thumbnail', 'blob-1'],
      ['download', 'asset-1'],
      ['thumbnail', 'blob-2'],
    ]
    for (const [i, [type, ref]] of jobs.entries())
      insertRow(db, 'jobs', { id: i + 1, type, ref, queue: 'download' })
    insertRow(db, 'settings', {
      key: 'jobs_control',
      value: JSON.stringify({
        paused: true,
        types: ['raw-upload', 'thumbnail'],
      }),
    })

    migrateRest(db)

    expect(
      db.$client.prepare('SELECT type, ref FROM jobs ORDER BY id').all(),
    ).toEqual([{ type: 'download', ref: 'asset-1' }])
    const control = db.$client
      .prepare(`SELECT value FROM settings WHERE key = 'jobs_control'`)
      .get()!
    expect(JSON.parse(String(control.value))).toEqual({
      paused: true,
      types: ['raw-upload'],
    })
    expect(columns(db, 'assets')).toEqual(
      expect.arrayContaining(['width', 'height', 'thumbnail_url']),
    )
  })
})

describe('web_session_devices', () => {
  test('sessions stay signed in: an id, used and made now, their expiry kept', async () => {
    const db = migratedBefore('web_session_devices')
    const digest = (value: string) =>
      createHash('sha256').update(value).digest('hex')
    const soon = Date.now() + 6 * 3_600_000
    insertRow(db, 'web_sessions', { digest: digest('a'), expires_at: soon })
    insertRow(db, 'web_sessions', {
      digest: digest('b'),
      expires_at: soon + 1,
    })
    const before = Date.now()

    migrateRest(db)

    const rows = db.$client
      .prepare('SELECT * FROM web_sessions ORDER BY expires_at')
      .all()
    expect(rows).toEqual([
      expect.objectContaining({ digest: digest('a'), expires_at: soon }),
      expect.objectContaining({ digest: digest('b'), expires_at: soon + 1 }),
    ])
    for (const row of rows) {
      expect(row.id).toMatch(/^[\da-f]{32}$/)
      expect(row.created_at).toBe(row.last_used_at)
      expect(Number(row.created_at)).toBeGreaterThanOrEqual(before - 1000)
      expect(Number(row.created_at)).toBeLessThanOrEqual(Date.now())
      expect([row.method, row.origin, row.device]).toEqual([null, null, null])
    }
    expect(rows[0]!.id).not.toBe(rows[1]!.id)
    expect(indexes(db, 'web_sessions')).toEqual([
      'web_sessions_expires',
      'web_sessions_user',
    ])

    // Their next request renews them, to a full 30 days.
    const ctx = { ...testContext(), db }
    const response = await createApi({ ctx }).request('/session', {
      headers: { Cookie: `${SESSION_COOKIE}=a` },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toContain(
      `Max-Age=${SESSION_TTL}`,
    )
    const renewed = db.$client
      .prepare('SELECT expires_at FROM web_sessions WHERE digest = ?')
      .get(digest('a'))!
    expect(Number(renewed.expires_at)).toBeGreaterThan(
      Date.now() + SESSION_TTL * 1000 - 60_000,
    )
    await ctx.queue.stop()
  })
})

describe('handle_profiles', () => {
  test('X profiles saved by their handle take the id the library knows for them', () => {
    const db = migratedBefore('handle_profiles')
    let n = 0
    /** An account and its versions' usernames, oldest first. */
    const account = (id: string, ...usernames: string[]) => {
      insertRow(db, 'entities', {
        id: `e${id}`,
        platform: 'x',
        kind: 'x.profile',
        external_id: id,
      })
      for (const username of usernames)
        insertRow(db, 'entity_versions', {
          id: `v${id}-${username}`,
          entity_id: `e${id}`,
          content_hash: `h${++n}`,
          data: JSON.stringify({ username, name: username }),
          created_at: n,
        })
    }
    /** A saved profile, with a version rooted at `root` (a version id). */
    const profile = (id: string, externalId: string, root?: string) => {
      insertRow(db, 'collections', {
        id,
        platform: 'x',
        kind: 'profile',
        external_id: externalId,
        url: `https://x.com/${externalId.replace('handle:', '')}`,
        created_at: ++n,
      })
      insertRow(db, 'library', { collection_id: id })
      if (!root) return
      insertRow(db, 'captures', { id: `k${id}`, collection_id: id })
      insertRow(db, 'revisions', {
        id: `r${id}`,
        collection_id: id,
        capture_id: `k${id}`,
        payload: '{}',
      })
      insertRow(db, 'revision_entities', {
        revision_id: `r${id}`,
        entity_key: 'author',
        entity_version_id: root,
        is_root: 1,
      })
      db.$client
        .prepare('UPDATE collections SET current_revision = ? WHERE id = ?')
        .run(`r${id}`, id)
    }
    // Known from a list, in its own letter case.
    account('1375391728614604800', 'VueUse')
    profile('stub', 'handle:vueuse')
    // Its own version shows the account.
    account('555', 'legacy')
    profile('own', 'handle:legacy', 'v555-legacy')
    // A version rooted at an account known by handle only: as without one.
    account('handle:old', 'old')
    account('321', 'Old')
    profile('rooted', 'handle:old', 'vhandle:old-old')
    // Another collection has the id already: left for the next capture.
    account('99', 'dup')
    profile('dup', 'handle:dup')
    profile('dup-id', '99')
    // Two accounts go by it, or it went by another name since.
    account('1', 'twice')
    account('2', 'twice')
    profile('ambiguous', 'handle:twice')
    account('777', 'renamed', 'newname')
    profile('renamed', 'handle:renamed')
    // Two handles of one account: the older one takes the id.
    account('888', 'first')
    profile('older', 'handle:first', 'v888-first')
    profile('newer', 'handle:second', 'v888-first')

    migrateRest(db)

    const rows = Object.fromEntries(
      db.$client
        .prepare('SELECT id, external_id, url FROM collections ORDER BY id')
        .all()
        .map((row) => [row.id, `${row.external_id} ${row.url}`]),
    )
    expect(rows).toEqual({
      stub: '1375391728614604800 https://x.com/i/user/1375391728614604800',
      own: '555 https://x.com/i/user/555',
      dup: 'handle:dup https://x.com/dup',
      'dup-id': '99 https://x.com/99',
      ambiguous: 'handle:twice https://x.com/twice',
      renamed: 'handle:renamed https://x.com/renamed',
      rooted: '321 https://x.com/i/user/321',
      older: '888 https://x.com/i/user/888',
      newer: 'handle:second https://x.com/second',
    })
    expect(
      db.$client
        .prepare(
          'SELECT external_id, collection_id FROM collection_identity_aliases ORDER BY external_id',
        )
        .all(),
    ).toEqual([
      { external_id: 'handle:first', collection_id: 'older' },
      { external_id: 'handle:legacy', collection_id: 'own' },
      { external_id: 'handle:old', collection_id: 'rooted' },
      { external_id: 'handle:vueuse', collection_id: 'stub' },
    ])
    // Which account went by a handle is read through the index.
    expect(
      db.$client
        .prepare(
          `EXPLAIN QUERY PLAN SELECT v.entity_id FROM entity_versions v
           WHERE lower(v.data ->> '$.username') = ?
             AND v.data ->> '$.username' IS NOT NULL`,
        )
        .all('vueuse')
        .map((row) => String(row.detail))
        .join('\n'),
    ).toContain('entity_versions_username')
  })
})

describe('folder_filter_tz', () => {
  test('folders saved with time_zone say tz, and nothing else changes', () => {
    const db = migratedBefore('folder_filter_tz')
    const filters = {
      zoned: 'saved_within=7d&sort=saved&time_zone=Asia%2FTokyo',
      first: 'time_zone=UTC',
      // A search for the words is no key.
      words: 'q=time_zone%3DUTC',
      plain: 'media_type=image',
    }
    for (const [id, filter] of Object.entries(filters))
      insertRow(db, 'folders', {
        id,
        name: id,
        filter,
        created_at: 1,
        updated_at: 1,
      })
    migrateRest(db, 'folder_queries')
    expect(
      Object.fromEntries(
        db.$client
          .prepare('SELECT id, filter FROM folders')
          .all()
          .map((row) => [row.id, row.filter]),
      ),
    ).toEqual({
      zoned: 'saved_within=7d&sort=saved&tz=Asia%2FTokyo',
      first: 'tz=UTC',
      words: 'q=time_zone%3DUTC',
      plain: 'media_type=image',
    })
  })
})

describe('folder_queries', () => {
  test('every folder’s filter becomes the query that says the same', () => {
    const db = migratedBefore('folder_queries')
    const red = '0193b6e0-0000-7000-8000-00000000000a'
    const blue = '0193b6e0-0000-7000-8000-00000000000b'
    const post = '0193b6e0-0000-7000-8000-00000000000c'
    const filters = {
      empty: '',
      words: 'q=cat+OR+-dog+%23cats+from%3Ax+say%22hi%22',
      kinds:
        'entity_type=x.post%2Cx.profile%2Cinstagram.post&media_type=image%2Ctext',
      mine: `author=x%2Fx.profile%2F1&author=x%2Fx.profile%2F2&tag=${red}%2C${blue}&tag_mode=all&not_tag=${post}`,
      some: `tag=${red}%2C${blue}&visibility=private&sensitive=not_contains&post_type=quote&source_state=deleted&related_to=${post}`,
      follows:
        'rel=mutual&rel_of=x%2Fx.profile%2F2&rel_of=x%2Fx.profile%2F1&rel_min=1',
      dates:
        'saved_from=2026-11-01T00%3A00%3A00%2B09%3A00&saved_before=2026-11-02T00%3A00%3A00.000Z&order=asc&sort=saved',
      recent: 'saved_within=7d&tz=Asia%2FTokyo&sort=published',
      // A zone without a relative date meant nothing.
      zoneless: 'tz=Asia%2FTokyo',
    }
    for (const [id, filter] of Object.entries(filters))
      insertRow(db, 'folders', {
        id,
        name: id,
        filter,
        created_at: 1,
        updated_at: 1,
      })
    // The columns before folders became each user's.
    migrateRest(db, 'per_user_organisation')
    expect(columns(db, 'folders')).toEqual([
      'id',
      'name',
      'created_at',
      'updated_at',
      'query',
      'sort',
      'order',
      'tz',
    ])
    const rows = db.$client
      .prepare('SELECT id, query, sort, "order", tz FROM folders')
      .all()
    expect(Object.fromEntries(rows.map(({ id, ...row }) => [id, row]))).toEqual(
      {
        empty: { query: '', sort: '', order: '', tz: '' },
        words: {
          query: 'cat "OR" "-dog" "#cats" "from:x" "say""hi"""',
          sort: '',
          order: '',
          tz: '',
        },
        kinds: {
          query:
            '((platform:instagram type:post) OR platform:x) (has:image OR -has:media)',
          sort: '',
          order: '',
          tz: '',
        },
        mine: {
          query: `(from:x/x.profile/1 OR from:x/x.profile/2) tag:${red} tag:${blue} -tag:${post}`,
          sort: '',
          order: '',
          tz: '',
        },
        some: {
          query: `protected:yes sensitive:no (tag:${red} OR tag:${blue}) related:${post} is:quote state:deleted`,
          sort: '',
          order: '',
          tz: '',
        },
        follows: {
          query: 'rel:mutual:1:x/x.profile/1,x/x.profile/2',
          sort: '',
          order: '',
          tz: '',
        },
        dates: {
          query:
            'saved-since:2026-10-31T15:00:00.000Z saved-until:2026-11-02T00:00:00.000Z',
          sort: 'saved',
          order: 'asc',
          tz: '',
        },
        recent: {
          query: 'saved:7d',
          sort: 'published',
          order: '',
          tz: 'Asia/Tokyo',
        },
        zoneless: { query: '', sort: '', order: '', tz: '' },
      },
    )
  })
})

describe('users', () => {
  const ORIGIN = 'https://midden.test'
  const sha = (value: string) =>
    createHash('sha256').update(value).digest('hex')
  const UUID7 =
    /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

  test('the owner becomes the one admin, and every session, passkey and token is theirs and still works', async () => {
    const db = migratedBefore('users')
    const now = Date.now()
    const earliest = now - 10 * 86_400_000
    insertRow(db, 'web_sessions', {
      digest: sha('cookie'),
      id: 's1',
      expires_at: now + 86_400_000,
      created_at: earliest + 1000,
      last_used_at: now,
      method: 'passkey',
      origin: ORIGIN,
      device: 'Safari · macOS',
    })
    const authenticator = softAuthenticator()
    insertRow(db, 'passkeys', {
      id: 'p1',
      credential_id: authenticator.id,
      rp_id: 'midden.test',
      name: 'Mac',
      public_key: authenticator.publicKey,
      transports: '["internal"]',
      created_at: earliest,
    })
    insertRow(db, 'api_tokens', {
      id: 't1',
      digest: sha('mdn_ro_old'),
      label: 'dev',
      permission: 'ro',
      created_at: earliest + 2000,
    })
    insertRow(db, 'api_token_usage', {
      token_id: 't1',
      day: '2026-11-20',
      endpoint: 'GET /agent/v1/posts',
      count: 7,
    })
    insertRow(db, 'passkey_tokens', {
      digest: sha('L'.repeat(43)),
      origin: ORIGIN,
      expires_at: now + 600_000,
    })

    migrateRest(db)

    const users = db.$client.prepare('SELECT * FROM users').all()
    expect(users).toEqual([
      {
        id: expect.stringMatching(UUID7),
        name: '管理员',
        role: 'admin',
        // `midden-owner`, the handle every passkey so far was made with.
        webauthn_id: Buffer.from('midden-owner').toString('base64url'),
        created_at: earliest,
        revoked_at: null,
        note: null,
      },
    ])
    const admin = users[0]!.id
    for (const table of ['web_sessions', 'passkeys', 'api_tokens'])
      expect([
        table,
        db.$client.prepare(`SELECT user_id FROM ${table}`).all(),
      ]).toEqual([table, [{ user_id: admin }]])
    expect(
      db.$client.prepare('SELECT * FROM web_sessions').get(),
    ).toMatchObject({
      digest: sha('cookie'),
      id: 's1',
      method: 'passkey',
      device: 'Safari · macOS',
    })
    expect(db.$client.prepare('SELECT * FROM api_token_usage').all()).toEqual([
      {
        token_id: 't1',
        day: '2026-11-20',
        endpoint: 'GET /agent/v1/posts',
        count: 7,
      },
    ])
    expect(indexes(db, 'passkeys')).toEqual(['passkeys_rp', 'passkeys_user'])
    expect(indexes(db, 'api_tokens')).toEqual(['api_tokens_user'])
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    // One admin, ever.
    expect(() =>
      insertRow(db, 'users', {
        id: 'u2',
        name: 'x',
        role: 'admin',
        webauthn_id: 'x',
      }),
    ).toThrow(/UNIQUE/)
    // A token's usage still goes with it.
    db.$client.exec(`DELETE FROM api_tokens WHERE id = 't1'`)
    expect(db.$client.prepare('SELECT * FROM api_token_usage').all()).toEqual(
      [],
    )
    insertRow(db, 'api_tokens', {
      id: 't1',
      digest: sha('mdn_ro_old'),
      user_id: admin,
      label: 'dev',
      permission: 'ro',
      created_at: earliest + 2000,
    })

    // The cookie, the passkey, the token and the link all work.
    const ctx = { ...testContext(), db }
    const app = createApi({ ctx, webAppUrl: `${ORIGIN}/` })
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    expect(
      (
        await app.request('/session', {
          headers: { Cookie: `${SESSION_COOKIE}=cookie` },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await app.request('/tags', {
          headers: { Authorization: 'Bearer mdn_ro_old' },
        })
      ).status,
    ).toBe(200)
    const options = (await (
      await post('/auth/passkey/options', {})
    ).json()) as PublicKeyCredentialRequestOptionsJSON
    const signedIn = await post('/auth/passkey', {
      response: authenticator.get(options, ORIGIN, 'midden.test'),
    })
    expect(signedIn.status).toBe(204)
    expect(signedIn.headers.get('set-cookie')).toContain(`${SESSION_COOKIE}=`)
    expect(
      (await post('/auth/passkey/register/options', { token: 'L'.repeat(43) }))
        .status,
    ).toBe(200)
    await ctx.queue.stop()
  })

  test('user_notes: a viewer’s note is the label of the invite they used; pending invites keep working, with no link to show', async () => {
    const db = migratedBefore('user_notes')
    const now = Date.now()
    const admin = db.$client
      .prepare(`SELECT id FROM users WHERE role = 'admin'`)
      .get()!.id as string
    for (const [id, name] of [
      ['v1', '小明'],
      ['v2', '小红'],
    ])
      insertRow(db, 'users', {
        id,
        name,
        role: 'viewer',
        webauthn_id: `h-${id}`,
        created_at: now,
      })
    insertRow(db, 'invites', {
      id: 'i1',
      digest: sha('used'),
      webauthn_id: 'h-v1',
      label: '同事',
      created_at: now - 1000,
      expires_at: now + 86_400_000,
      used_at: now,
      used_by: 'v1',
    })
    const token = 'P'.repeat(43)
    insertRow(db, 'invites', {
      id: 'i2',
      digest: sha(token),
      webauthn_id: 'h-new',
      label: '还没来',
      created_at: now,
      expires_at: now + 86_400_000,
    })

    migrateRest(db)

    expect(
      db.$client
        .prepare('SELECT id, name, note FROM users ORDER BY role, id')
        .all(),
    ).toEqual([
      { id: admin, name: '管理员', note: null },
      { id: 'v1', name: '小明', note: '同事' },
      // Their invite already pruned: no note.
      { id: 'v2', name: '小红', note: null },
    ])
    expect(
      db.$client.prepare('SELECT id, sealed_token FROM invites').all(),
    ).toEqual([
      { id: 'i1', sealed_token: null },
      { id: 'i2', sealed_token: null },
    ])
    const ctx = { ...testContext(), db }
    const app = createApi({ ctx, webAppUrl: `${ORIGIN}/` })
    const asAdmin = createSession(db, admin)
    const listed = await app.request('/invites', {
      headers: { Cookie: `${SESSION_COOKIE}=${asAdmin}` },
    })
    expect(await listed.json()).toMatchObject([{ id: 'i2', url: null }])
    expect(
      (
        await app.request('/auth/invite/check', {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        })
      ).status,
    ).toBe(200)
    await ctx.queue.stop()
  })

  test('a new database has the admin alone, joined now', () => {
    const before = Date.now()
    const db = openDatabase(':memory:')
    const users = db.$client.prepare('SELECT * FROM users').all()
    expect(users).toEqual([
      expect.objectContaining({
        role: 'admin',
        name: '管理员',
        webauthn_id: 'bWlkZGVuLW93bmVy',
      }),
    ])
    expect(Number(users[0]!.created_at)).toBeGreaterThanOrEqual(before - 1000)
  })
})

describe('note_search', () => {
  test('the notes there are, folded and indexed; the triggers keep them in step', () => {
    const db = migratedBefore('note_search')
    const notes: Record<string, string> = {
      c1: 'Ｒｅｍｅｍｂｅｒ 貓咪',
      c2: '',
      c3: '​',
      c4: 'plain note',
    }
    for (const [id, note] of Object.entries(notes)) {
      insertRow(db, 'collections', { id, external_id: id })
      insertRow(db, 'library', { collection_id: id, note, created_at: 1 })
    }
    // The triggers on the library's notes, before notes became each user's.
    migrateRest(db, 'per_user_organisation')
    const kept = () =>
      db.$client
        .prepare('SELECT collection_id, note FROM note_search ORDER BY 1')
        .all()
    const find = (table: string, match: string) =>
      db.$client
        .prepare(
          `SELECT n.collection_id AS id FROM ${table} f
          JOIN note_search n ON n.id = f.rowid
          WHERE ${table} MATCH ? ORDER BY 1`,
        )
        .all(match)
        .map((row) => row.id)
    expect(kept()).toEqual([
      { collection_id: 'c1', note: 'remember 猫咪' },
      { collection_id: 'c4', note: 'plain note' },
    ])
    expect(find('note_fts', '"remember"')).toEqual(['c1'])
    expect(find('note_cjk', '"猫咪"')).toEqual(['c1'])
    expect(checkSearchIndexes(db).every(intact)).toBe(true)
    const version = () =>
      db.$client.prepare('SELECT n FROM library_version').get()!.n as number
    const at = version()
    db.$client
      .exec(`UPDATE library SET note = 'Changed' WHERE collection_id = 'c1';
      UPDATE library SET note = 'new one' WHERE collection_id = 'c2';
      UPDATE library SET note = '' WHERE collection_id = 'c4';`)
    expect(version()).toBe(at + 3)
    insertRow(db, 'collections', { id: 'c5', external_id: 'c5' })
    insertRow(db, 'library', { collection_id: 'c5', note: 'saved with one' })
    db.$client.exec(`DELETE FROM library WHERE collection_id = 'c2'`)
    expect(kept()).toEqual([
      { collection_id: 'c1', note: 'changed' },
      { collection_id: 'c5', note: 'saved with one' },
    ])
    expect(find('note_fts', '"remember"')).toEqual([])
    expect(find('note_cjk', '"猫咪"')).toEqual([])
    expect(find('note_fts', '"one"')).toEqual(['c5'])
    expect(checkSearchIndexes(db).every(intact)).toBe(true)
  })
})

describe('catalog_reposted', () => {
  test('fills reposted from all revisions of saved collections and moves library_version on update', () => {
    const db = migratedBefore('catalog_reposted')
    const addEntity = (id: string, kind: string) => {
      insertRow(db, 'entities', { id, kind, external_id: id })
      insertRow(db, 'entity_versions', {
        id: `v_${id}`,
        entity_id: id,
        content_hash: id,
        data: '{}',
      })
    }
    const addItem = (
      id: string,
      rootEntity: string | null,
      options: { saved?: boolean; kind?: string; quotes?: number } = {},
    ) => {
      const kind = options.kind ?? 'x.post'
      insertRow(db, 'collections', { id, external_id: id })
      if (options.saved !== false)
        insertRow(db, 'library', { collection_id: id, created_at: 1 })
      insertRow(db, 'captures', {
        id: `cp_${id}`,
        collection_id: id,
        state: 'complete',
      })
      insertRow(db, 'revisions', {
        id: `rev_${id}`,
        collection_id: id,
        capture_id: `cp_${id}`,
        content_hash: id,
        payload: '{}',
        content_bytes: 2,
        created_at: 1,
      })
      if (rootEntity) {
        insertRow(db, 'revision_entities', {
          revision_id: `rev_${id}`,
          entity_key: 'root',
          entity_version_id: `v_${rootEntity}`,
          is_root: 1,
        })
      }
      insertRow(db, 'catalog', {
        collection_id: id,
        revision_id: `rev_${id}`,
        revision_at: 1,
        observed_at: 1,
        published_at: 1,
        storage_bytes: 0,
        root_entity_id: rootEntity,
        root_kind: rootEntity ? kind : null,
        author_name: '',
        has_media: 0,
        has_image: 0,
        has_video: 0,
        has_sensitive: 0,
        quotes: options.quotes ?? 0,
      })
    }

    for (const id of [
      'e_orig',
      'e_post_target',
      'e_reposter',
      'e_prof_target',
      'e_prof',
      'e_hist_target',
      'e_hist_reposter',
      'e_nonroot_target',
      'e_nonroot_holder',
      'e_nonroot_source',
      'e_unsaved_target',
      'e_unsaved_reposter',
    ])
      addEntity(id, id === 'e_prof' ? 'x.profile' : 'x.post')

    addItem('orig', 'e_orig')
    addItem('nograph', null)
    addItem('post_target', 'e_post_target', { quotes: 1 })
    addItem('reposter', 'e_reposter')
    addItem('prof_target', 'e_prof_target')
    addItem('prof', 'e_prof', { kind: 'x.profile' })
    addItem('hist_target', 'e_hist_target')
    addItem('hist_reposter', 'e_hist_reposter')
    addItem('nonroot_target', 'e_nonroot_target')
    addItem('nonroot_source', 'e_nonroot_source')
    addItem('unsaved_target', 'e_unsaved_target')
    addItem('unsaved_reposter', 'e_unsaved_reposter', { saved: false })

    // 1. Saved post reposting `e_post_target`
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_reposter',
      entity_key: 't',
      entity_version_id: 'v_e_post_target',
      is_root: 0,
    })
    insertRow(db, 'entity_relations', {
      revision_id: 'rev_reposter',
      source_key: 'root',
      target_key: 't',
      kind: 'reposted',
    })

    // 2. Saved profile reposting `e_prof_target`
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_prof',
      entity_key: 't',
      entity_version_id: 'v_e_prof_target',
      is_root: 0,
    })
    insertRow(db, 'entity_relations', {
      revision_id: 'rev_prof',
      source_key: 'root',
      target_key: 't',
      kind: 'reposted',
    })

    // 3. Historical (older) revision of saved `hist_reposter` reposted `e_hist_target`,
    //    while its head revision (`rev_hist_reposter`) does not.
    insertRow(db, 'captures', {
      id: 'cp_hist_old',
      collection_id: 'hist_reposter',
      state: 'complete',
    })
    insertRow(db, 'revisions', {
      id: 'rev_hist_old',
      collection_id: 'hist_reposter',
      capture_id: 'cp_hist_old',
      content_hash: 'old',
      payload: '{}',
      content_bytes: 2,
      created_at: 0,
    })
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_hist_old',
      entity_key: 'root',
      entity_version_id: 'v_e_hist_reposter',
      is_root: 1,
    })
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_hist_old',
      entity_key: 't',
      entity_version_id: 'v_e_hist_target',
      is_root: 0,
    })
    insertRow(db, 'entity_relations', {
      revision_id: 'rev_hist_old',
      source_key: 'root',
      target_key: 't',
      kind: 'reposted',
    })

    // 4. Non-root entity inside saved `nonroot_source` reposting `e_nonroot_target`
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_nonroot_source',
      entity_key: 'holder',
      entity_version_id: 'v_e_nonroot_holder',
      is_root: 0,
    })
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_nonroot_source',
      entity_key: 't',
      entity_version_id: 'v_e_nonroot_target',
      is_root: 0,
    })
    insertRow(db, 'entity_relations', {
      revision_id: 'rev_nonroot_source',
      source_key: 'holder',
      target_key: 't',
      kind: 'reposted',
    })

    // 5. Unsaved collection reposting `e_unsaved_target` must not count.
    insertRow(db, 'revision_entities', {
      revision_id: 'rev_unsaved_reposter',
      entity_key: 't',
      entity_version_id: 'v_e_unsaved_target',
      is_root: 0,
    })
    insertRow(db, 'entity_relations', {
      revision_id: 'rev_unsaved_reposter',
      source_key: 'root',
      target_key: 't',
      kind: 'reposted',
    })

    migrateRest(db)

    const flags = Object.fromEntries(
      (
        db.$client
          .prepare('SELECT collection_id, reposted FROM catalog ORDER BY 1')
          .all() as { collection_id: string; reposted: number }[]
      ).map((r) => [r.collection_id, r.reposted]),
    )
    expect(flags).toEqual({
      hist_reposter: 0,
      hist_target: 1,
      nograph: 0,
      nonroot_source: 0,
      nonroot_target: 1,
      orig: 0,
      post_target: 1,
      prof: 0,
      prof_target: 1,
      reposter: 0,
      unsaved_reposter: 0,
      unsaved_target: 0,
    })

    const version = () =>
      db.$client.prepare('SELECT n FROM library_version').get()!.n as number
    const at = version()
    db.$client.exec(
      `UPDATE catalog SET reposted = 1 WHERE collection_id = 'orig'`,
    )
    expect(version()).toBe(at + 1)
  })
})

describe('per_user_organisation', () => {
  test('tags, notes and folders become the admin’s, and all that names them stays', () => {
    const db = migratedBefore('per_user_organisation')
    const one = <T>(sql: string, ...params: string[]) =>
      db.$client.prepare(sql).get(...params) as T
    const all = (sql: string) => db.$client.prepare(sql).all()
    const admin = one<{ id: string }>(
      `SELECT id FROM users WHERE role = 'admin'`,
    ).id
    insertRow(db, 'users', {
      id: 'viewer',
      name: 'v',
      role: 'viewer',
      webauthn_id: 'v',
      created_at: 1,
    })
    for (const [id, note] of [
      ['c1', 'Ｒｅｍｅｍｂｅｒ 貓咪'],
      ['c2', ''],
      ['c3', 'plain note'],
    ] as const) {
      insertRow(db, 'collections', { id, external_id: id })
      insertRow(db, 'library', { collection_id: id, note, created_at: 1 })
    }
    for (const [id, name] of [
      ['t1', 'red'],
      ['t2', 'blue'],
    ])
      insertRow(db, 'tags', { id, name })
    for (const [collection, tag] of [
      ['c1', 't1'],
      ['c2', 't1'],
      ['c2', 't2'],
    ])
      insertRow(db, 'collection_tags', {
        collection_id: collection,
        tag_id: tag,
      })
    insertRow(db, 'folders', {
      id: 'f1',
      name: 'Reds',
      query: 'tag:t1',
      created_at: 1,
      updated_at: 2,
    })
    insertRow(db, 'folder_counts', {
      folder_id: 'f1',
      key: 'k',
      version: 3,
      count: 2,
      types: '{}',
      counted_at: 4,
    })
    for (const watch of [
      { id: 'w1', folder_id: 'f1' },
      { id: 'w2', collection_id: 'c1' },
    ])
      insertRow(db, 'watches', {
        ...watch,
        every_count: 1,
        every_unit: 'day',
        anchor_at: 1,
        options: '{}',
        next_run_at: 5,
        created_at: 1,
      })
    for (const [id, watch] of [
      ['u1', 'w1'],
      ['u2', 'w2'],
      ['u3', null],
    ])
      insertRow(db, 'updates', {
        id,
        target: 'folder',
        collection_ids: '[]',
        options: '{}',
        watch_id: watch,
        origin: watch ? 'watch' : 'manual',
        created_at: 1,
      })
    insertRow(db, 'captures', {
      id: 'k1',
      collection_id: 'c1',
      scope: 'public',
    })
    insertRow(db, 'submissions', {
      id: 's1',
      capture_id: 'k1',
      idem_key: 's1',
      created_at: 1,
    })
    insertRow(db, 'identity_requests', {
      id: 'i1',
      idem_key: 'i1',
      request: '{}',
      created_at: 1,
    })

    migrateRest(db)
    expect(all('PRAGMA foreign_key_check')).toEqual([])
    // Tags and folders, the admin's, with their ids; what names them stays.
    expect(all('SELECT id, user_id, name FROM tags ORDER BY id')).toEqual([
      { id: 't1', user_id: admin, name: 'red' },
      { id: 't2', user_id: admin, name: 'blue' },
    ])
    expect(
      all('SELECT collection_id, tag_id FROM collection_tags ORDER BY 1, 2'),
    ).toEqual([
      { collection_id: 'c1', tag_id: 't1' },
      { collection_id: 'c2', tag_id: 't1' },
      { collection_id: 'c2', tag_id: 't2' },
    ])
    expect(
      all(
        'SELECT id, user_id, name, query, created_at, updated_at FROM folders',
      ),
    ).toEqual([
      {
        id: 'f1',
        user_id: admin,
        name: 'Reds',
        query: 'tag:t1',
        created_at: 1,
        updated_at: 2,
      },
    ])
    expect(all('SELECT folder_id, version, count FROM folder_counts')).toEqual([
      { folder_id: 'f1', version: 3, count: 2 },
    ])
    expect(
      all(
        'SELECT id, user_id, folder_id, collection_id FROM watches ORDER BY id',
      ),
    ).toEqual([
      { id: 'w1', user_id: admin, folder_id: 'f1', collection_id: null },
      { id: 'w2', user_id: admin, folder_id: null, collection_id: 'c1' },
    ])
    expect(
      all('SELECT id, watch_id, user_id FROM updates ORDER BY id'),
    ).toEqual([
      { id: 'u1', watch_id: 'w1', user_id: admin },
      { id: 'u2', watch_id: 'w2', user_id: admin },
      { id: 'u3', watch_id: null, user_id: admin },
    ])
    // Notes, the admin's, searchable as before; the library has none.
    expect(columns(db, 'library')).not.toContain('note')
    expect(
      all('SELECT user_id, collection_id, note FROM notes ORDER BY 2'),
    ).toEqual([
      { user_id: admin, collection_id: 'c1', note: 'Ｒｅｍｅｍｂｅｒ 貓咪' },
      { user_id: admin, collection_id: 'c3', note: 'plain note' },
    ])
    expect(
      all('SELECT user_id, collection_id, note FROM note_search ORDER BY 2'),
    ).toEqual([
      { user_id: admin, collection_id: 'c1', note: 'remember 猫咪' },
      { user_id: admin, collection_id: 'c3', note: 'plain note' },
    ])
    const find = (table: string, match: string) =>
      db.$client
        .prepare(
          `SELECT n.collection_id AS id FROM ${table} f
          JOIN note_search n ON n.id = f.rowid
          WHERE ${table} MATCH ? ORDER BY 1`,
        )
        .all(match)
        .map((row) => row.id)
    expect(find('note_fts', '"remember"')).toEqual(['c1'])
    expect(find('note_cjk', '"猫咪"')).toEqual(['c1'])
    expect(checkSearchIndexes(db).every(intact)).toBe(true)
    // Who captured and added everything so far: the admin.
    expect(all('SELECT DISTINCT added_by FROM library')).toEqual([
      { added_by: admin },
    ])
    for (const table of ['captures', 'submissions', 'identity_requests'])
      expect([table, all(`SELECT DISTINCT user_id FROM ${table}`)]).toEqual([
        table,
        [{ user_id: admin }],
      ])

    // The triggers keep a note's search row and the counts' version in step.
    const version = () => one<{ n: number }>('SELECT n FROM library_version').n
    const at = version()
    db.$client.exec(`
      UPDATE notes SET note = 'Changed' WHERE collection_id = 'c1';
      INSERT INTO notes (user_id, collection_id, note)
        VALUES ('viewer', 'c1', 'theirs too');
      DELETE FROM notes WHERE collection_id = 'c3';`)
    expect(version()).toBe(at + 3)
    expect(
      all('SELECT user_id, collection_id, note FROM note_search ORDER BY 1'),
    ).toEqual(
      [
        { user_id: admin, collection_id: 'c1', note: 'changed' },
        { user_id: 'viewer', collection_id: 'c1', note: 'theirs too' },
      ].toSorted((a, b) => a.user_id.localeCompare(b.user_id)),
    )
    expect(find('note_fts', '"plain"')).toEqual([])
    db.$client.exec(`DELETE FROM library WHERE collection_id = 'c1'`)
    expect(all('SELECT * FROM notes')).toEqual([])
    expect(all('SELECT * FROM note_search')).toEqual([])
    expect(checkSearchIndexes(db).every(intact)).toBe(true)
    // Names are each user's: the viewer may have a red of their own.
    db.$client.exec(`INSERT INTO tags (id, user_id, name)
      VALUES ('t3', 'viewer', 'red')`)
    expect(() =>
      db.$client.exec(`INSERT INTO tags (id, user_id, name)
        VALUES ('t4', 'viewer', 'red')`),
    ).toThrow(/UNIQUE/)
  })
})

describe('drop_site_selections', () => {
  test('rows of no user go; users’ own stay', () => {
    const db = migratedBefore('drop_site_selections')
    for (const [adapter, user, id] of [
      ['x', '', null],
      ['instagram', '', 'shared'],
      ['x', 'friend', null],
      ['instagram', 'friend', 'own'],
    ])
      insertRow(db, 'account_selections', {
        adapter_id: adapter!,
        user_id: user!,
        connection_id: id!,
      })
    migrateRest(db)
    expect(
      db.$client
        .prepare(
          'SELECT adapter_id, user_id FROM account_selections ORDER BY 1, 2',
        )
        .all(),
    ).toEqual([
      { adapter_id: 'instagram', user_id: 'friend' },
      { adapter_id: 'x', user_id: 'friend' },
    ])
  })
})

describe('user_capture', () => {
  test('viewers become users; each user may watch the same account; jobs say whose they are', () => {
    const db = migratedBefore('user_capture')
    const one = <T>(sql: string, ...params: string[]) =>
      db.$client.prepare(sql).get(...params) as T
    const admin = one<{ id: string }>(
      `SELECT id FROM users WHERE role = 'admin'`,
    ).id
    insertRow(db, 'users', {
      id: 'friend',
      name: 'f',
      role: 'viewer',
      webauthn_id: 'f',
      created_at: 1,
    })
    insertRow(db, 'collections', { id: 'c1', external_id: 'c1' })
    insertRow(db, 'library', { collection_id: 'c1', created_at: 1 })
    insertRow(db, 'watches', {
      id: 'w1',
      user_id: admin,
      collection_id: 'c1',
      every_count: 1,
      every_unit: 'day',
      anchor_at: 1,
      options: '{}',
      next_run_at: 1,
      created_at: 1,
    })
    insertRow(db, 'jobs', {
      type: 'fetch',
      ref: 'x',
      queue: 'capture',
      max_attempts: 3,
      run_at: 1,
      created_at: 1,
    })
    migrateRest(db)
    expect(
      db.$client.prepare('SELECT id, role FROM users ORDER BY role').all(),
    ).toEqual([
      { id: admin, role: 'admin' },
      { id: 'friend', role: 'user' },
    ])
    // The job queued before is nobody's, as maintenance is.
    expect(one('SELECT user_id FROM jobs')).toEqual({ user_id: null })
    // The other user watches the same account; the admin a second time not.
    const watch = (id: string, user: string) =>
      insertRow(db, 'watches', {
        id,
        user_id: user,
        collection_id: 'c1',
        every_count: 1,
        every_unit: 'day',
        anchor_at: 1,
        options: '{}',
        next_run_at: 1,
        created_at: 1,
      })
    watch('w2', 'friend')
    expect(() => watch('w3', admin)).toThrow(/UNIQUE/)
    expect(
      db.$client
        .prepare(
          `SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN
            ('library_added_by', 'submissions_user_records',
             'identity_requests_user_records', 'updates_user_created')
          ORDER BY name`,
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      'identity_requests_user_records',
      'library_added_by',
      'submissions_user_records',
      'updates_user_created',
    ])
  })
})

describe('revision_graph_skeleton', () => {
  test('revisions keep the skeleton storedPayload writes, moved past the last row; content_bytes stays', () => {
    const db = migratedBefore('revision_graph_skeleton')
    const whole: Payload = {
      text: 'An invented sentence.',
      text_kind: 'plain',
      warnings: [],
      adapter_version: '1',
      graph: {
        root: 'post',
        entities: [
          {
            key: 'author',
            type: 'fake.profile',
            external_id: '7',
            data: { name: 'Author' },
            resource_indices: [1],
            context_only: true,
            id: 'e_author',
            version_id: 'v_author',
          },
          {
            key: 'post',
            type: 'fake.post',
            external_id: '1',
            data: { text: 'An invented sentence.' },
            resource_indices: [0],
            id: 'e_post',
            version_id: 'v_post',
          },
          {
            key: 'mention',
            type: 'fake.profile',
            external_id: '8',
            data: {},
            id: 'e_mention',
            version_id: 'v_mention',
          },
        ],
        relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
      },
      metrics: { 'fake.post/1': { '/likes': 3 } },
      metric_paths: { 'fake.post': ['/likes'] },
    }
    const plain: Payload = {
      text: 'Plain.',
      text_kind: 'plain',
      warnings: ['A made-up warning.'],
      adapter_version: '1',
      metrics: { 'fake.post/2': { '/likes': 1 } },
    }
    const rows: [string, Payload][] = [
      ['rev_whole', whole],
      ['rev_plain', plain],
      ['rev_empty', { ...whole, graph: { ...whole.graph!, entities: [] } }],
    ]
    insertRow(db, 'collections', { id: 'c', external_id: '1' })
    for (const [id, payload] of rows) {
      insertRow(db, 'captures', {
        id: `cp_${id}`,
        collection_id: 'c',
        state: 'complete',
      })
      insertRow(db, 'revisions', {
        id,
        collection_id: 'c',
        capture_id: `cp_${id}`,
        content_hash: id,
        payload: JSON.stringify(payload),
        content_bytes: 1234,
        created_at: 1,
      })
    }
    const rowids = () =>
      db.$client
        .prepare('SELECT id, rowid AS n FROM revisions ORDER BY rowid')
        .all()
        .map((row) => [row.id, row.n])
    expect(rowids()).toEqual([
      ['rev_whole', 1],
      ['rev_plain', 2],
      ['rev_empty', 3],
    ])
    migrateRest(db)
    expect(rowids()).toEqual([
      ['rev_whole', 4],
      ['rev_plain', 5],
      ['rev_empty', 6],
    ])
    for (const [id, payload] of rows) {
      const row = db.$client
        .prepare('SELECT payload, content_bytes FROM revisions WHERE id = ?')
        .get(id)!
      // The same JSON a revision written now stores, key order included.
      expect(JSON.stringify(JSON.parse(String(row.payload)))).toBe(
        JSON.stringify(storedPayload(payload)),
      )
      expect(row.content_bytes).toBe(1234)
    }
  })
})
