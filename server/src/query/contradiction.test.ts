// Conditions that exclude each other: which pairs count, what an OR keeps,
// and that a list or count of such a query reads nothing.
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  countCollections,
  listCollections,
  selectedAmong,
  updateSelection,
  type CollectionFilter,
} from '#library/list.ts'
import { capture, entity, graph, libraryContext } from '#testing/library.ts'
import { SYSTEM } from '#users/principal.ts'
import { OWNER_LIMITS, parseQuery } from './ast.ts'
import { compileQuery, type Types } from './compile.ts'
import { filterConditions, withoutContradictions } from './contradiction.ts'
import { printQuery } from './print.ts'
import type { CaptureContext } from '#capture/context.ts'

const TYPES: Types = {
  platforms: ['x', 'instagram'],
  posts: ['x.post', 'instagram.post'],
  accounts: ['x.profile', 'instagram.profile'],
}

function check(query: string, filter: CollectionFilter = {}) {
  const node = parseQuery(query, OWNER_LIMITS)!
  const checked = withoutContradictions(
    node,
    filterConditions(filter, TYPES),
    TYPES,
  )
  return { node, checked }
}

const terms = (query: string, filter?: CollectionFilter) =>
  check(query, filter).checked.contradiction?.terms

describe('what excludes each other', () => {
  test.each([
    ['platform:x platform:instagram', ['platform:x', 'platform:instagram']],
    ['is:repost is:quote', ['is:repost', 'is:quote']],
    ['is:original is:quote', ['is:original', 'is:quote']],
    ['type:post type:profile', ['type:post', 'type:profile']],
    ['protected:yes protected:no', ['protected:yes', 'protected:no']],
    ['sensitive:yes sensitive:no', ['sensitive:yes', 'sensitive:no']],
    ['state:deleted state:suspended', ['state:deleted', 'state:suspended']],
    ['is:repost -is:repost', ['is:repost', '-is:repost']],
    ['-state:deleted state:deleted', ['-state:deleted', 'state:deleted']],
    ['platform:x -platform:x', ['platform:x', '-platform:x']],
    ['type:profile -type:profile', ['type:profile', '-type:profile']],
    ['#cats -#cats', ['#cats', '-#cats']],
    ['from:@alice -from:@alice', ['from:@alice', '-from:@alice']],
    ['has:image -has:image', ['has:image', '-has:image']],
    // Among other terms, the first pair that clashes.
    [
      'cat platform:x is:quote sensitive:yes platform:instagram is:repost',
      ['platform:x', 'platform:instagram'],
    ],
  ])('%s', (query, pair) => {
    const { checked } = check(query)
    expect(checked.contradiction?.terms).toEqual(pair)
    expect(checked.node.type).toBe('none')
  })

  test.each([
    '(platform:x OR platform:instagram)',
    'platform:x type:profile',
    'platform:x -platform:instagram',
    'has:image has:video',
    '-is:repost -is:quote',
    '-state:deleted state:suspended',
    '-sensitive:yes -sensitive:no',
    'is:quote OR is:repost',
    // A `-` around a group is left as it is.
    '-(is:repost is:quote)',
    // A word's search has a fuzzy tier its negation lacks.
    'cat -cat',
    '"black cat" -"black cat"',
    // For anyone but the admin `note:` is a word.
    'note:a -note:a',
    'from:@alice from:@bob',
    'lang:ja lang:en',
  ])('not: %s', (query) => {
    const { node, checked } = check(query)
    expect(checked.contradiction).toBeUndefined()
    // Untouched: the very same tree.
    expect(checked.node).toBe(node)
  })

  test('an OR loses the branches that select nothing, and is nothing without any', () => {
    const kept = (query: string) => {
      const { checked } = check(query)
      expect(checked.contradiction).toBeUndefined()
      return printQuery(checked.node as never)
    }
    expect(kept('cat (platform:x platform:instagram OR is:quote)')).toBe(
      'cat is:quote',
    )
    expect(kept('cat (is:quote OR is:repost -is:repost OR has:image)')).toBe(
      'cat (is:quote OR has:image)',
    )
    // Against the terms around it.
    expect(kept('platform:x (platform:instagram OR is:quote)')).toBe(
      'platform:x is:quote',
    )
    expect(
      terms('(platform:x platform:instagram) OR (is:repost is:quote)'),
    ).toEqual(['platform:x', 'platform:instagram'])
    expect(terms('platform:x (platform:instagram OR -platform:x)')).toEqual([
      'platform:x',
      'platform:instagram',
    ])
  })

  test('the list filter’s own conditions, as the query language says them', () => {
    expect(terms('sensitive:no', { sensitive: 'contains' })).toEqual([
      'sensitive:yes',
      'sensitive:no',
    ])
    expect(terms('-protected:yes', { visibility: 'private' })).toEqual([
      'protected:yes',
      '-protected:yes',
    ])
    expect(terms('state:suspended', { sourceState: 'deleted' })).toEqual([
      'state:deleted',
      'state:suspended',
    ])
    expect(terms('is:repost', { postType: 'post,quote' })).toEqual([
      '(is:original OR is:quote)',
      'is:repost',
    ])
    // The web's posts tab and its platform filter.
    const instagramPosts = { entityType: 'instagram.post' }
    expect(terms('platform:x', instagramPosts)).toEqual([
      'platform:instagram',
      'platform:x',
    ])
    expect(terms('type:profile', instagramPosts)).toEqual([
      'type:post',
      'type:profile',
    ])
    expect(
      terms('platform:x', { entityType: 'x.post,instagram.post' }),
    ).toBeUndefined()
    expect(
      terms('type:profile', { entityType: 'x.post,instagram.post' }),
    ).toEqual(['type:post', 'type:profile'])
    // Types that are no platform's every kind are named one by one.
    expect(
      terms('platform:x', { entityType: 'instagram.post,x.profile' }),
    ).toBeUndefined()
    expect(
      terms('type:post', { entityType: 'instagram.profile,x.profile' }),
    ).toEqual(['type:profile', 'type:post'])
    expect(
      terms('-platform:x', { entityType: 'x.post,instagram.profile' }),
    ).toBeUndefined()
    expect(
      terms('type:post', { entityType: 'x.profile,instagram.post' }),
    ).toBeUndefined()
    // Among a collection's related ones a repost is one of it.
    expect(
      terms('is:repost', { postType: 'quote', relatedTo: crypto.randomUUID() }),
    ).toBeUndefined()
  })
})

describe('a list that selects nothing', () => {
  let ctx: CaptureContext | undefined
  afterEach(async () => {
    await ctx?.queue.stop()
    ctx = undefined
  })

  async function library() {
    const made = libraryContext((req) => ({
      text: `post ${req.externalId}`,
      graph: graph([entity('root', 'fake.post', req.externalId)]),
    }))
    ctx = made.ctx
    for (const id of ['1', '2'])
      await capture(made.ctx, `https://fake.test/p/${id}`)
    return made.ctx
  }

  test('reads nothing, and says which two conditions', async () => {
    const ctx = await library()
    const compile = (q: string, filter: CollectionFilter = {}) =>
      compileQuery(q, {
        db: ctx.db,
        types: ctx.platforms.types(),
        principal: SYSTEM,
        kind: 'all',
        filter,
        limits: OWNER_LIMITS,
      })!
    const statements = vi.spyOn(ctx.db.$client, 'prepare')
    const read = (q: string, filter?: CollectionFilter) => {
      const compiled = compile(q, filter)
      statements.mockClear()
      const list = listCollections(
        ctx,
        compiled.filter,
        undefined,
        undefined,
        undefined,
        compiled.extra,
      )
      const count = countCollections(
        ctx.db,
        compiled.filter,
        undefined,
        compiled.extra,
      )
      const ids = list.items.map((c) => c.id)
      const among = selectedAmong(ctx.db, compiled.filter, ids, compiled.extra)
      const update = updateSelection(
        ctx.db,
        compiled.filter,
        10,
        compiled.extra,
      )
      return {
        compiled,
        list,
        count,
        among,
        update,
        statements: statements.mock.calls.length,
      }
    }

    // The spy sees what a list reads.
    const some = read('is:original')
    expect(some.list.items).toHaveLength(2)
    expect(some.count.count).toBe(2)
    expect(some.statements).toBeGreaterThan(0)
    expect(some.compiled.contradiction).toBeUndefined()

    for (const [q, filter, pair] of [
      ['is:repost is:quote', {}, ['is:repost', 'is:quote']],
      ['post -is:original is:original', {}, ['-is:original', 'is:original']],
      [
        'sensitive:no',
        { sensitive: 'contains' },
        ['sensitive:yes', 'sensitive:no'],
      ],
      [
        'type:profile',
        { entityType: 'fake.post' },
        ['type:post', 'type:profile'],
      ],
    ] as const) {
      const none = read(q, filter)
      expect(none.compiled.contradiction).toEqual({ terms: pair })
      expect(none.compiled.extra?.contradiction).toEqual({ terms: pair })
      expect(none.list).toEqual({ items: [] })
      expect(none.count).toEqual({ count: 0, types: {} })
      expect(none.update).toEqual([])
      expect(none.statements).toBe(0)
    }

    // An OR is fine, and a branch that selects nothing only goes.
    for (const q of [
      'is:original OR is:quote',
      '(is:repost is:quote) OR is:original',
    ]) {
      const kept = read(q)
      expect(kept.compiled.contradiction).toBeUndefined()
      expect(kept.list.items).toHaveLength(2)
      expect(kept.count.count).toBe(2)
    }
    // What the list refuses it still refuses.
    expect(() => read('is:repost is:quote', { sort: 'nonsense' })).toThrow()
  })
})
