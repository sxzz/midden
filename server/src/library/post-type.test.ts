// Post-type classification via `catalog.reposted`: equivalence with a
// read-time subquery across filters, query terms, negations, ORs and
// `relatedTo`, maintenance across every write path, and production-sized
// query plans.
import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { aggregate } from '#agent/aggregate.ts'
import { typeCatalog } from '#agent/runner.ts'
import { submit } from '#capture/submit.ts'
import { catalog, library } from '#db/schema.ts'
import { compileQuery } from '#query/compile.ts'
import {
  capture,
  entity,
  expectCatalogFresh,
  graph,
  image,
  libraryContext,
} from '#testing/library.ts'
import { plannerStats, plansOf } from '#testing/plans.ts'
import { SYSTEM } from '#users/principal.ts'
import { adminId } from '#users/users.ts'
import { markRepostedBy, refreshRepostedRemoved } from './catalog.ts'
import { filterCounts, selectionCounts } from './counts.ts'
import { deleteAll, deleteCollection, deleteCollections } from './delete.ts'
import {
  countCollections,
  countCollectionsTogether,
  listCollections,
  type CollectionFilter,
  type QueryExtra,
} from './list.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { FetchResponse } from '#platforms/protocol.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  if (ctx) expectCatalogFresh(ctx)
  ctx = undefined
})

type Route = () => Partial<FetchResponse>

function setup(routes: Record<string, Route>) {
  const made = libraryContext((req) => {
    const route = routes[req.externalId]
    if (!route) throw new Error(`no route for ${req.externalId}`)
    return route()
  })
  ctx = made.ctx
  return made
}

const post = (id: string) => `https://fake.test/p/${id}`
const profile = (id: string) => `https://fake.test/u/${id}`

const plainPost = (
  id: string,
  extra: {
    author?: string
    quotes?: string
    /** An account in its graph reposted this post, as on X. */
    reposts?: string
    /** It reposts this post itself, as a Telegram forward does. */
    forwards?: string
    /** A forward whose origin is hidden: no post to point at. */
    hiddenForward?: boolean
    media?: boolean
    nonRootRepost?: string
    text?: string
  } = {},
): Partial<FetchResponse> => {
  const entities = [
    entity(
      'root',
      'fake.post',
      id,
      extra.hiddenForward ? { forwarded_from: { name: 'Someone' } } : {},
    ),
  ]
  const relations: [string, string, string][] = []
  if (extra.author) {
    entities.push(entity('author', 'fake.profile', extra.author))
    relations.push(['root', 'authored_by', 'author'])
  }
  if (extra.quotes) {
    entities.push(entity('quoted', 'fake.post', extra.quotes))
    relations.push(['root', 'quoted', 'quoted'])
  }
  if (extra.reposts) {
    entities.push(
      entity('reposter', 'fake.profile', `reposter-${id}`),
      entity('reposted', 'fake.post', extra.reposts),
    )
    relations.push(['reposter', 'reposted', 'reposted'])
  }
  if (extra.forwards) {
    entities.push(entity('original', 'fake.post', extra.forwards))
    relations.push(['root', 'reposted', 'original'])
  }
  if (extra.nonRootRepost) {
    entities.push(
      entity('holder', 'fake.profile', `holder-${id}`),
      entity('indirect', 'fake.post', extra.nonRootRepost),
    )
    relations.push(
      ['root', 'mentions', 'holder'],
      ['holder', 'reposted', 'indirect'],
    )
  }
  return {
    text: extra.text ?? `post ${id}`,
    ...(extra.media
      ? { resources: [image(`https://fake.test/i/${id}.jpg`)] }
      : {}),
    graph: graph(entities, ...relations),
  }
}

/**
 * The post types as a read-time query, run directly against the database
 * to establish ground truth for every saved collection: reposted by an
 * account in any saved collection's revision, or a repost by itself (its
 * newest revision's root reposts a post, or is a forward).
 */
function legacyPostTypes(c: CaptureContext): Map<string, string> {
  const rows = c.db.all<{ id: string; post_type: string }>(sql`
    SELECT k.collection_id AS id,
      CASE
        WHEN k.root_entity_id IN (
          SELECT version.entity_id FROM entity_relations edge
          JOIN revision_entities target ON target.revision_id = edge.revision_id
            AND target.entity_key = edge.target_key
          JOIN entity_versions version ON version.id = target.entity_version_id
          JOIN revision_entities source ON source.revision_id = edge.revision_id
            AND source.entity_key = edge.source_key
          JOIN entity_versions source_version
            ON source_version.id = source.entity_version_id
          JOIN entities account ON account.id = source_version.entity_id
          JOIN revisions owner ON owner.id = edge.revision_id
          JOIN library saved ON saved.collection_id = owner.collection_id
          WHERE edge.kind = 'reposted' AND account.kind = 'fake.profile')
          THEN 'repost'
        WHEN k.root_kind = 'fake.post' AND k.root_entity_id IN (
          SELECT version.entity_id FROM revision_entities root
          JOIN entity_versions version ON version.id = root.entity_version_id
          WHERE root.revision_id = k.revision_id AND root.is_root = 1
            AND (version.data ->> 'forwarded_from' IS NOT NULL
              OR EXISTS (SELECT 1 FROM entity_relations own
                WHERE own.revision_id = root.revision_id
                  AND own.source_key = root.entity_key
                  AND own.kind = 'reposted')))
          THEN 'repost'
        WHEN k.quotes THEN 'quote'
        ELSE 'post' END AS post_type
    FROM catalog k JOIN library l ON l.collection_id = k.collection_id`)
  return new Map(rows.map((row) => [row.id, row.post_type]))
}

function allIds(
  c: CaptureContext,
  filter: CollectionFilter = {},
  extra?: QueryExtra,
): string[] {
  const out: string[] = []
  let cursor: string | undefined
  do {
    const page = listCollections(c, filter, cursor, undefined, 20, extra)
    out.push(...page.items.map((item) => item.id))
    cursor = page.next_cursor
  } while (cursor)
  return out.toSorted()
}

const repostedFlag = (c: CaptureContext, collectionId: string) =>
  c.db
    .select({ reposted: catalog.reposted })
    .from(catalog)
    .where(eq(catalog.collectionId, collectionId))
    .get()?.reposted

describe('post_type flag equivalence', () => {
  test('matches legacy SQL across all filters, queries, negations, ORs, aggregate and relatedTo', async () => {
    let changingTarget = 'hist_target'
    const { ctx } = setup({
      // Plain original posts (with and without media)
      orig1: () => plainPost('orig1', { author: '1', media: true }),
      orig2: () => plainPost('orig2', { author: '2' }),
      // Graphless post (`root_entity_id IS NULL`)
      nograph: () => ({ text: 'no graph' }),
      // Plain quote post
      quote1: () => plainPost('quote1', { author: '1', quotes: 'orig1' }),
      // Quote post that is also reposted: must classify as `repost`, not `quote`
      quote_reposted: () =>
        plainPost('quote_reposted', {
          author: '2',
          quotes: 'orig1',
          media: true,
        }),
      // Target reposted by an account a saved post names
      post_target: () => plainPost('post_target', { author: '1' }),
      reposter_post: () =>
        plainPost('reposter_post', { author: '2', reposts: 'post_target' }),
      // Target reposted by a saved profile
      prof_target: () => plainPost('prof_target', { author: '2' }),
      // Target reposted by a non-root entity inside a saved post
      nonroot_target: () => plainPost('nonroot_target', { author: '1' }),
      nonroot_source: () =>
        plainPost('nonroot_source', {
          author: '2',
          nonRootRepost: 'nonroot_target',
        }),
      // Target reposted only in a superseded (historical) revision
      hist_target: () => plainPost('hist_target', { author: '1' }),
      new_target: () => plainPost('new_target', { author: '1' }),
      changing_reposter: () =>
        plainPost('changing_reposter', {
          author: '2',
          reposts: changingTarget,
          text: `pointing at ${changingTarget}`,
        }),
      // A post that reposts another itself (a forward) is the repost; the
      // post it reposts stays an original.
      self_target: () => plainPost('self_target', { author: '2' }),
      self_repost: () =>
        plainPost('self_repost', { author: '1', forwards: 'self_target' }),
      // A forward whose origin is hidden points at nothing.
      hidden_forward: () =>
        plainPost('hidden_forward', { author: '2', hiddenForward: true }),
      // Target reposted only by an unsaved (deleted) collection
      unsaved_target: () => plainPost('unsaved_target', { author: '1' }),
      deleted_reposter: () =>
        plainPost('deleted_reposter', {
          author: '2',
          reposts: 'unsaved_target',
        }),
      // Profile that reposts `prof_target` and `quote_reposted`
      '1': () => ({
        text: 'Profile One',
        graph: graph(
          [
            entity('root', 'fake.profile', '1', { username: 'one' }),
            entity('r1', 'fake.post', 'prof_target'),
            entity('r2', 'fake.post', 'quote_reposted'),
          ],
          ['root', 'reposted', 'r1'],
          ['root', 'reposted', 'r2'],
        ),
      }),
      // Profile Two: authored `prof_target` (related via authored_by, NOT reposted)
      '2': () => ({
        text: 'Profile Two',
        graph: graph([
          entity('root', 'fake.profile', '2', { username: 'two' }),
        ]),
      }),
    })

    const saved: Record<string, string> = {}
    for (const id of [
      'orig1',
      'orig2',
      'nograph',
      'quote1',
      'quote_reposted',
      'post_target',
      'reposter_post',
      'prof_target',
      'nonroot_target',
      'nonroot_source',
      'hist_target',
      'new_target',
      'changing_reposter',
      'unsaved_target',
      'deleted_reposter',
      'self_target',
      'self_repost',
      'hidden_forward',
    ])
      saved[id] = (await capture(ctx, post(id))).collectionId
    saved.p1 = (await capture(ctx, profile('1'))).collectionId
    saved.p2 = (await capture(ctx, profile('2'))).collectionId

    // Recapture `changing_reposter` so its new revision points at `new_target`
    // instead of `hist_target`. Historical revision keeps `hist_target` reposted.
    changingTarget = 'new_target'
    await capture(ctx, {
      url: post('changing_reposter'),
      refreshId: saved.changing_reposter,
      key: 'recapture-changing',
    })

    // Delete `deleted_reposter` from library (revisions stay until maintenance):
    // `unsaved_target` must no longer count as reposted.
    deleteCollection(ctx.db, saved.deleted_reposter!)

    const truth = legacyPostTypes(ctx)
    // Sanity-check every special semantic case against the legacy SQL itself.
    expect(truth.get(saved.orig1!)).toBe('post')
    expect(truth.get(saved.nograph!)).toBe('post')
    expect(truth.get(saved.quote1!)).toBe('quote')
    expect(truth.get(saved.quote_reposted!)).toBe('repost')
    expect(truth.get(saved.post_target!)).toBe('repost')
    expect(truth.get(saved.prof_target!)).toBe('repost')
    expect(truth.get(saved.nonroot_target!)).toBe('repost')
    expect(truth.get(saved.hist_target!)).toBe('repost')
    expect(truth.get(saved.new_target!)).toBe('repost')
    expect(truth.get(saved.unsaved_target!)).toBe('post')
    expect(truth.get(saved.self_repost!)).toBe('repost')
    expect(truth.get(saved.self_target!)).toBe('post')
    expect(truth.get(saved.hidden_forward!)).toBe('repost')
    expect(truth.get(saved.reposter_post!)).toBe('post')
    expect(truth.get(saved.p1!)).toBe('post')

    const kindOf = new Map(
      ctx.db
        .select({ id: catalog.collectionId, kind: catalog.rootKind })
        .from(catalog)
        .all()
        .map((r) => [r.id, r.kind]),
    )
    const hasImage = new Set(
      ctx.db
        .select({ id: catalog.collectionId })
        .from(catalog)
        .where(eq(catalog.hasImage, true))
        .all()
        .map((r) => r.id),
    )

    // 1. All 7 non-empty subsets of `post_type`, with and without `entityType`.
    const subsets = [
      ['post'],
      ['quote'],
      ['repost'],
      ['post', 'quote'],
      ['quote', 'repost'],
      ['post', 'repost'],
      ['post', 'quote', 'repost'],
    ]
    for (const entityType of [undefined, 'fake.post'] as const) {
      const filters: CollectionFilter[] = subsets.map((types) => ({
        postType: types.join(','),
        ...(entityType ? { entityType } : {}),
      }))
      const together = countCollectionsTogether(ctx.db, filters)
      for (const [i, types] of subsets.entries()) {
        const expected = [...truth.entries()]
          .filter(
            ([id, t]) =>
              types.includes(t) &&
              (!entityType || kindOf.get(id) === entityType),
          )
          .map(([id]) => id)
          .toSorted()
        const filter = filters[i]!
        expect(allIds(ctx, filter), JSON.stringify(filter)).toEqual(expected)
        const counted = countCollections(ctx.db, filter)
        expect(counted.count, JSON.stringify(filter)).toBe(expected.length)
        expect(together[i], JSON.stringify(filter)).toEqual(counted)
      }
    }

    // 2. Query language `is:` forms, negations, ORs and combinations.
    const types = typeCatalog(ctx.platforms)
    const runQuery = (q: string) => {
      const compiled = compileQuery(q, {
        db: ctx.db,
        types,
        principal: SYSTEM,
        kind: 'all',
        scoped: true,
        filter: {},
      })!
      const listed = allIds(ctx, compiled.filter, compiled.extra)
      const counted = countCollections(
        ctx.db,
        compiled.filter,
        undefined,
        compiled.extra,
      )
      expect(counted.count, q).toBe(listed.length)
      return listed
    }
    const matching = (pred: (id: string, t: string) => boolean) =>
      [...truth.entries()]
        .filter(([id, t]) => pred(id, t))
        .map(([id]) => id)
        .toSorted()

    const queryCases: [string, (id: string, t: string) => boolean][] = [
      ['is:original', (_, t) => t === 'post'],
      ['is:quote', (_, t) => t === 'quote'],
      ['is:repost', (_, t) => t === 'repost'],
      ['-is:original', (_, t) => t !== 'post'],
      ['-is:quote', (_, t) => t !== 'quote'],
      ['-is:repost', (_, t) => t !== 'repost'],
      ['is:original OR is:quote', (_, t) => t === 'post' || t === 'quote'],
      ['is:quote OR is:repost', (_, t) => t === 'quote' || t === 'repost'],
      ['is:original OR is:repost', (_, t) => t === 'post' || t === 'repost'],
      ['is:original OR is:quote OR is:repost', () => true],
      ['-is:original -is:quote', (_, t) => t === 'repost'],
      ['-is:original -is:repost', (_, t) => t === 'quote'],
      ['-is:quote -is:repost', (_, t) => t === 'post'],
      ['-is:original -is:quote -is:repost', () => false],
      ['is:repost is:quote', () => false],
      ['-(is:quote OR is:repost)', (_, t) => t === 'post'],
      ['(-is:original OR is:quote)', (_, t) => t !== 'post'],
      ['is:repost OR has:image', (id, t) => t === 'repost' || hasImage.has(id)],
      ['-is:original has:image', (id, t) => t !== 'post' && hasImage.has(id)],
      ['is:quote OR -is:repost', (_, t) => t !== 'repost'],
    ]
    for (const [q, pred] of queryCases)
      expect(runQuery(q), q).toEqual(matching(pred))

    // 3. `aggregate by=type` agrees with the legacy classification.
    const agg = aggregate(
      { db: ctx.db, blobs: ctx.blobs, types, principal: SYSTEM },
      { params: { by: ['type'], q: ['type:post OR type:profile'] } },
    )
    const expectedBuckets: Record<string, number> = {}
    for (const [id, t] of truth) {
      const kind = kindOf.get(id)
      // `type:post OR type:profile` excludes graphless items (`root_kind IS NULL`).
      if (!kind) continue
      const bucket = kind.endsWith('.profile')
        ? 'profile'
        : t === 'post'
          ? 'original'
          : t
      expectedBuckets[bucket] = (expectedBuckets[bucket] ?? 0) + 1
    }
    expect(
      Object.fromEntries(agg.buckets.map((b) => [b.key, b.count])),
    ).toEqual(expectedBuckets)

    // 4. `relatedTo` judges an account's reposts by the pair relation, not
    // the global flag: `prof_target` and `quote_reposted` are reposted by
    // `p1` (so repost under `p1`), while `p2` authored them without
    // reposting them (so `post` and `quote` under `p2`, even though
    // `catalog.reposted` is 1 globally). A post that is a repost by itself
    // is one under its author too.
    expect(
      allIds(ctx, {
        relatedTo: saved.p1!,
        postType: 'repost',
        entityType: 'fake.post',
      }),
    ).toEqual(
      [
        saved.prof_target!,
        saved.quote_reposted!,
        saved.self_repost!,
      ].toSorted(),
    )
    expect(
      allIds(ctx, {
        relatedTo: saved.p2!,
        postType: 'repost',
        entityType: 'fake.post',
      }),
    ).toEqual([saved.hidden_forward!])
    expect(
      allIds(ctx, {
        relatedTo: saved.p2!,
        postType: 'quote',
        entityType: 'fake.post',
      }),
    ).toEqual([saved.quote_reposted!])
    expect(
      allIds(ctx, {
        relatedTo: saved.p2!,
        postType: 'post',
        entityType: 'fake.post',
      }),
    ).toContain(saved.prof_target!)
  })
})

describe('reposted flag write paths', () => {
  test('save repost (either order), delete reposting/reposted, re-save, recapture and deleteAll', async () => {
    let changingTarget = 'old_t'
    const { ctx } = setup({
      t1: () => plainPost('t1'),
      t2: () => plainPost('t2'),
      t3: () => plainPost('t3'),
      old_t: () => plainPost('old_t'),
      new_t: () => plainPost('new_t'),
      rt1: () => plainPost('rt1', { reposts: 't1' }),
      rt2: () => plainPost('rt2', { reposts: 't2' }),
      rt3a: () => plainPost('rt3a', { reposts: 't3' }),
      rt3b: () => plainPost('rt3b', { reposts: 't3' }),
      rt_change: () =>
        plainPost('rt_change', {
          reposts: changingTarget,
          text: `reposting ${changingTarget}`,
        }),
      fw: () => plainPost('fw', { forwards: 't3' }),
      rt_fw: () => plainPost('rt_fw', { reposts: 'fw' }),
    })

    // 1. Save target first, then save reposting post: target flips 0 -> 1,
    //    and cached counts invalidate.
    const t1 = (await capture(ctx, post('t1'))).collectionId
    expect(repostedFlag(ctx, t1)).toBe(false)
    expect(filterCounts(ctx.db, 'post_type=repost').count).toBe(0)

    const rt1 = (await capture(ctx, post('rt1'))).collectionId
    expect(repostedFlag(ctx, t1)).toBe(true)
    expect(repostedFlag(ctx, rt1)).toBe(false)
    expect(filterCounts(ctx.db, 'post_type=repost').count).toBe(1)

    // 2. Save reposting post first, then save target: target starts as 1.
    const rt2 = (await capture(ctx, post('rt2'))).collectionId
    const t2 = (await capture(ctx, post('t2'))).collectionId
    expect(repostedFlag(ctx, t2)).toBe(true)
    expect(
      selectionCounts(ctx.db, { filter: { postType: 'repost' } }).count,
    ).toBe(2)

    // 3. Delete the only reposting post (`rt1`): `t1` flips 1 -> 0 immediately
    //    (even while `rt1`'s revisions remain uncollected).
    deleteCollection(ctx.db, rt1)
    expect(repostedFlag(ctx, t1)).toBe(false)
    expect(filterCounts(ctx.db, 'post_type=repost').count).toBe(1)

    // 4. Re-submit the deleted reposting post before maintenance collects its
    //    revisions: re-entering `library` flips `t1` back to 1 right away.
    submit(ctx, {
      userId: adminId(ctx.db),
      url: post('rt1'),
      key: 'resave-rt1',
    })
    expect(repostedFlag(ctx, t1)).toBe(true)
    expect(filterCounts(ctx.db, 'post_type=repost').count).toBe(2)
    await ctx.queue.drain()
    expect(repostedFlag(ctx, t1)).toBe(true)

    // 5. Multiple reposters (`rt3a`, `rt3b` -> `t3`): deleting one keeps `t3`
    //    as 1; deleting the second clears it to 0.
    const t3 = (await capture(ctx, post('t3'))).collectionId
    const rt3a = (await capture(ctx, post('rt3a'))).collectionId
    const rt3b = (await capture(ctx, post('rt3b'))).collectionId
    expect(repostedFlag(ctx, t3)).toBe(true)
    deleteCollection(ctx.db, rt3a)
    expect(repostedFlag(ctx, t3)).toBe(true)
    deleteCollection(ctx.db, rt3b)
    expect(repostedFlag(ctx, t3)).toBe(false)

    // 6. Delete the reposted post (`t2`): gone from counts; deleting `rt2`
    //    while `t2` is unsaved still clears `t2`'s catalog flag so re-saving
    //    `t2` does not resurrect a stale `reposted = 1`.
    deleteCollection(ctx.db, t2)
    expect(filterCounts(ctx.db, 'post_type=repost').count).toBe(1)
    deleteCollection(ctx.db, rt2)
    expect(repostedFlag(ctx, t2)).toBe(false)
    submit(ctx, { userId: adminId(ctx.db), url: post('t2'), key: 'resave-t2' })
    await ctx.queue.drain()
    expect(repostedFlag(ctx, t2)).toBe(false)

    // 7. Recapture changing the relation: historical revision keeps `old_t`
    //    reposted while `new_t` becomes reposted; deleting `rt_change` clears
    //    both.
    const oldT = (await capture(ctx, post('old_t'))).collectionId
    const newT = (await capture(ctx, post('new_t'))).collectionId
    const rtChange = (await capture(ctx, post('rt_change'))).collectionId
    expect(repostedFlag(ctx, oldT)).toBe(true)
    expect(repostedFlag(ctx, newT)).toBe(false)

    changingTarget = 'new_t'
    await capture(ctx, {
      url: post('rt_change'),
      refreshId: rtChange,
      key: 'recapture-rt-change',
    })
    expect(repostedFlag(ctx, oldT)).toBe(true)
    expect(repostedFlag(ctx, newT)).toBe(true)

    deleteCollections(ctx.db, [rtChange])
    expect(repostedFlag(ctx, oldT)).toBe(false)
    expect(repostedFlag(ctx, newT)).toBe(false)

    // 8. `deleteAll` with cutoff clears only targets whose reposters went,
    //    and full `deleteAll` clears the rest.
    const cutoff = new Date(Date.now() + 10_000)
    const later = new Date(Date.now() + 20_000)
    ctx.db
      .update(library)
      .set({ createdAt: later })
      .where(eq(library.collectionId, t1))
      .run()
    // `rt1` is before `cutoff` -> removed; `t1` stays in library -> flag 0.
    deleteAll(ctx.db, cutoff)
    expect(repostedFlag(ctx, t1)).toBe(false)
    // Put `rt1` back and clear the whole library.
    submit(ctx, {
      userId: adminId(ctx.db),
      url: post('rt1'),
      key: 'resave-rt1-again',
    })
    expect(repostedFlag(ctx, t1)).toBe(true)
    deleteAll(ctx.db, new Date(Date.now() + 60_000))
    expect(repostedFlag(ctx, t1)).toBe(false)

    // 9. A post that reposts another itself stays a repost whatever else
    //    goes: losing the account that also reposted it, and an emptied
    //    library. The post it reposts is not one for it.
    const fw = (await capture(ctx, post('fw'))).collectionId
    const rtFw = (await capture(ctx, post('rt_fw'))).collectionId
    const t3Again = (await capture(ctx, post('t3'))).collectionId
    expect(repostedFlag(ctx, fw)).toBe(true)
    expect(repostedFlag(ctx, t3Again)).toBe(false)
    deleteCollection(ctx.db, rtFw)
    expect(repostedFlag(ctx, fw)).toBe(true)
    deleteAll(ctx.db, new Date(Date.now() + 120_000))
    expect(repostedFlag(ctx, fw)).toBe(true)
  })
})

describe('post_type query plans', () => {
  test('counts cover from catalog_post_type and lists walk their sort index under production stats', async () => {
    const { ctx } = setup({
      p1: () => plainPost('p1'),
      p2: () => plainPost('p2', { quotes: 'p1' }),
      p3: () => plainPost('p3', { reposts: 'p1' }),
    })
    const p1 = (await capture(ctx, post('p1'))).collectionId
    await capture(ctx, post('p2'))
    const p3 = (await capture(ctx, post('p3'))).collectionId

    plannerStats(ctx.db)
    const types = typeCatalog(ctx.platforms)

    // Counts: every post-type filter and compiled `is:` / `-is:` query uses
    // `COVERING INDEX catalog_post_type` with no table scan or `entity_relations`.
    const countFilters: [string, CollectionFilter, QueryExtra | undefined][] = [
      [
        'post_type=repost',
        { postType: 'repost', entityType: 'fake.post' },
        undefined,
      ],
      [
        'post_type=quote',
        { postType: 'quote', entityType: 'fake.post' },
        undefined,
      ],
      [
        'post_type=post',
        { postType: 'post', entityType: 'fake.post' },
        undefined,
      ],
      ['post_type=repost (any type)', { postType: 'repost' }, undefined],
      [
        'post_type=quote,repost',
        { postType: 'quote,repost', entityType: 'fake.post' },
        undefined,
      ],
      [
        'post_type=post,quote',
        { postType: 'post,quote', entityType: 'fake.post' },
        undefined,
      ],
      [
        'post_type=post,repost',
        { postType: 'post,repost', entityType: 'fake.post' },
        undefined,
      ],
    ]
    for (const q of [
      'is:repost',
      'is:quote',
      'is:original',
      '-is:original',
      '-is:repost',
      '-is:quote',
      'is:quote OR is:repost',
    ]) {
      const compiled = compileQuery(q, {
        db: ctx.db,
        types,
        principal: SYSTEM,
        kind: 'all',
        scoped: true,
        filter: { entityType: 'fake.post' },
      })!
      countFilters.push([q, compiled.filter, compiled.extra])
    }

    for (const [label, filter, extra] of countFilters) {
      const [plan] = plansOf(ctx.db, 'FROM catalog k', () =>
        countCollections(ctx.db, filter, undefined, extra),
      )
      expect(plan, label).toMatch(/USING COVERING INDEX catalog_post_type/)
      expect(plan, label).not.toMatch(/\bSCAN k\b(?! USING)/)
      expect(plan, label).not.toContain('entity_relations')
    }

    // Lists: walking the sort index with no temp B-tree sort and no
    // `entity_relations`.
    const listCases: [
      string,
      CollectionFilter,
      QueryExtra | undefined,
      RegExp,
    ][] = [
      [
        'list repost (updated)',
        { postType: 'repost', entityType: 'fake.post' },
        undefined,
        /catalog_observed/,
      ],
      [
        'list quote (published)',
        { postType: 'quote', entityType: 'fake.post', sort: 'published' },
        undefined,
        /catalog_published/,
      ],
      [
        'list post (updated)',
        { postType: 'post', entityType: 'fake.post' },
        undefined,
        /catalog_observed/,
      ],
      [
        'list post,quote (saved)',
        { postType: 'post,quote', entityType: 'fake.post', sort: 'saved' },
        undefined,
        /library_created/,
      ],
      [
        'list quote,repost (storage)',
        { postType: 'quote,repost', entityType: 'fake.post', sort: 'storage' },
        undefined,
        /catalog_storage/,
      ],
    ]
    for (const q of ['-is:original', '-is:repost', '-is:quote']) {
      const compiled = compileQuery(q, {
        db: ctx.db,
        types,
        principal: SYSTEM,
        kind: 'all',
        scoped: true,
        filter: { entityType: 'fake.post' },
      })!
      listCases.push([
        `list ${q}`,
        compiled.filter,
        compiled.extra,
        /catalog_observed/,
      ])
    }
    for (const [label, filter, extra, sortIndex] of listCases) {
      const [plan] = plansOf(ctx.db, 'FROM catalog k', () =>
        listCollections(ctx, filter, undefined, undefined, 20, extra),
      )
      expect(plan, label).toMatch(sortIndex)
      expect(plan, label).not.toContain('USE TEMP B-TREE FOR ORDER BY')
      expect(plan, label).not.toContain('entity_relations')
    }

    // Write-path maintenance queries: indexed seeks only, no table scans.
    const [markPlan] = plansOf(ctx.db, 'UPDATE catalog SET reposted = 1', () =>
      markRepostedBy(ctx.db, [p3]),
    )
    expect(markPlan).toContain('catalog_root')
    expect(markPlan).toMatch(
      /SEARCH edge USING (COVERING )?INDEX (entity_relations_kind|sqlite_autoindex_entity_relations_1)/,
    )
    expect(markPlan).not.toMatch(
      /SCAN (catalog|revisions|entity_relations|revision_entities|entity_versions|library)\b/,
    )

    const [clearPlan] = plansOf(ctx.db, 'UPDATE catalog SET reposted = 0', () =>
      refreshRepostedRemoved(ctx.db, [p1]),
    )
    expect(clearPlan).toContain('catalog_root')
    expect(clearPlan).toMatch(
      /SEARCH edge USING (COVERING )?INDEX (entity_relations_kind|sqlite_autoindex_entity_relations_1)/,
    )
    expect(clearPlan).not.toMatch(
      /SCAN (catalog|revisions|entity_relations|revision_entities|entity_versions|library)\b/,
    )
  })
})
