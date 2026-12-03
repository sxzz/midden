import { afterEach, describe, expect, test } from 'vitest'
import { capture, entity, graph, libraryContext } from '#testing/library.ts'
import { SYSTEM } from '#users/principal.ts'
import { listCollections } from './list.ts'
import { getPublicCollection } from './public.ts'
import { getCollection } from './read.ts'
import { createShare } from './shares.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { EntityView } from './views.ts'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const post = (id: string) => `https://fake.test/p/${id}`

/**
 * Posts where `quotes[n]` is what post `n` quotes, each written by account
 * `a<n>`. Nothing is captured until a test asks.
 */
function setup(quotes: Record<string, string>) {
  const made = libraryContext((req) => {
    const id = req.externalId
    const quoted = quotes[id]
    return {
      text: `text of ${id}`,
      summary: `summary of ${id}`,
      graph: graph(
        [
          entity('root', 'fake.post', id),
          entity('author', 'fake.profile', `a${id}`, { name: `Author ${id}` }),
          ...(quoted ? [entity('quote', 'fake.post', quoted)] : []),
        ],
        ['root', 'authored_by', 'author'],
        ...(quoted
          ? [['root', 'quoted', 'quote'] as [string, string, string]]
          : []),
      ),
    }
  })
  ctx = made.ctx
  return made.ctx
}

const quoteOf = (c: CaptureContext, id: string) =>
  getCollection(c, id).graph!.entities.find((e) => e.key === 'quote')!

/** The posts down a chain of `saved_reference`, by platform id. */
function chain(entity: EntityView | undefined): string[] {
  const ids: string[] = []
  for (let e = entity; e; e = e.saved_reference?.entity) ids.push(e.external_id)
  return ids
}

describe('nested quotes', () => {
  test('a quote shows its saved quotes three cards down, then only that there is more', async () => {
    const c = setup({ 1: '2', 2: '3', 3: '4', 4: '5', 5: '6' })
    const saved: Record<string, string> = {}
    for (const id of ['6', '5', '4', '3', '2', '1'])
      saved[id] = (await capture(c, post(id))).collectionId
    const quote = quoteOf(c, saved[1]!)
    expect(chain(quote)).toEqual(['2', '3', '4', '5'])
    // Each card down to the third reads its saved post as the first does.
    const second = quote.saved_reference!
    expect(second.type).toBe('quoted')
    expect(second.entity).toMatchObject({
      saved_collection_id: saved[3],
      saved_text: 'text of 3',
      saved_author: { external_id: 'a3', data: { name: 'Author 3' } },
    })
    const third = second.entity.saved_reference!.entity
    expect(third).toMatchObject({
      saved_collection_id: saved[4],
      saved_text: 'text of 4',
    })
    // Below the third: the next post's id alone, unread though it is saved.
    const more = third.saved_reference!.entity
    expect(more).toMatchObject({ external_id: '5', data: {} })
    expect(more.saved_collection_id).toBeUndefined()
    expect(more.saved_text).toBeUndefined()
    expect(more.saved_reference).toBeUndefined()
  })

  test('an unsaved post ends the chain at its card', async () => {
    const c = setup({ 1: '2', 2: '3', 3: '4' })
    await capture(c, post('2'))
    const quoting = await capture(c, post('1'))
    const quote = quoteOf(c, quoting.collectionId)
    // 3 is known only by 2's reference: a card with its id, nothing below.
    expect(chain(quote)).toEqual(['2', '3'])
    expect(quote.saved_reference!.entity.saved_collection_id).toBeUndefined()
  })

  test('a cycle stops before a post comes round again', async () => {
    const c = setup({ 1: '2', 2: '3', 3: '2' })
    await capture(c, post('3'))
    await capture(c, post('2'))
    const quoting = await capture(c, post('1'))
    expect(chain(quoteOf(c, quoting.collectionId))).toEqual(['2', '3'])
  })

  test('a post quoting what quotes it never nests in its own quote', async () => {
    const c = setup({ 1: '2', 2: '1' })
    const one = await capture(c, post('1'))
    await capture(c, post('2'))
    expect(chain(quoteOf(c, one.collectionId))).toEqual(['2'])
  })

  test('list rows nest as the post does; incoming quotes do not', async () => {
    const c = setup({ 1: '2', 2: '3' })
    await capture(c, post('3'))
    const quoted = await capture(c, post('2'))
    await capture(c, post('1'))
    const row = listCollections(c).items.find(
      (item) => item.external_id === '1',
    )!
    expect(chain(row.graph!.entities.find((e) => e.key === 'quote'))).toEqual([
      '2',
      '3',
    ])
    // 1 quotes 2: on 2's page, its card is what quotes it, not a chain.
    const incoming = getCollection(c, quoted.collectionId).incoming_relations!
    expect(incoming.map((i) => i.entity.external_id)).toEqual(['1'])
    expect(incoming[0]!.entity.saved_reference).toBeUndefined()
  })
})

test('a quoted post’s poll reads with its newest counts at every level', async () => {
  let votes = 3
  const made = libraryContext((req) => {
    const id = req.externalId
    const quoted = ({ 1: '2', 2: '3' } as Record<string, string>)[id]
    const root = entity('root', 'fake.post', id, {
      // Post 1 has no poll; those it quotes do.
      ...(id === '1'
        ? {}
        : {
            poll: { choices: [{ label: 'Tea' }, { label: 'Coffee' }] },
            poll_votes_1: votes,
            poll_votes_2: 1,
          }),
    })
    return {
      text: `text of ${id}`,
      graph: graph(
        [root, ...(quoted ? [entity('quote', 'fake.post', quoted)] : [])],
        ...(quoted
          ? [['root', 'quoted', 'quote'] as [string, string, string]]
          : []),
      ),
    }
  })
  ctx = made.ctx
  await capture(ctx, post('3'))
  const second = await capture(ctx, post('2'))
  const quoting = await capture(ctx, post('1'))
  // Newer counts alone make no new version, and still show.
  votes = 8
  await capture(ctx, { url: post('2'), refreshId: second.collectionId })
  const quote = quoteOf(ctx, quoting.collectionId)
  const share = createShare(ctx.db, {
    target: 'collection',
    id: quoting.collectionId,
  }).slug
  const shared = getPublicCollection(
    { ...ctx, principal: SYSTEM },
    share,
    quoting.collectionId,
  )
  expect(
    shared.graph!.entities.find((e) => e.key === 'quote')!.saved_poll,
  ).toEqual(quote.saved_poll)
  expect(quote.saved_poll?.data).toEqual({
    poll: { choices: [{ label: 'Tea' }, { label: 'Coffee' }] },
    poll_votes_1: 8,
    poll_votes_2: 1,
  })
  expect(quote.saved_reference!.entity.saved_poll?.data.poll_votes_1).toBe(3)
})
