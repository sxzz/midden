import { expect, it } from 'vitest'
import { incomingTitle, relationCards } from './post-relations'
import { collection, entity } from './testing/api'
import type { Collection } from './api'

const root = entity({ key: 'post', type: 'x.post', external_id: '1' })
const post = (key: string, id: string) =>
  entity({
    key,
    type: 'x.post',
    external_id: id,
    saved_collection_id: `saved-${key}`,
    data: { text: key },
  })
const account = entity({
  key: 'reposter',
  type: 'x.profile',
  external_id: '9',
  saved_collection_id: 'saved-reposter',
  data: { username: 'reposter' },
})
function withIncoming(
  incoming: Collection['incoming_relations'],
  relations: NonNullable<Collection['graph']>['relations'] = [],
  entities = [root],
) {
  return collection({
    graph: { root: 'post', entities, relations },
    incoming_relations: incoming,
  })
}

it('heads those quoting or reposting a post with their counts alone', () => {
  const cards = relationCards(
    withIncoming([
      { type: 'quoted', entity: post('q1', '11') },
      { type: 'reposted', entity: post('r1', '21') },
      { type: 'quoted', entity: post('q2', '12') },
      { type: 'reposted', entity: account },
      { type: 'quoted', entity: post('q3', '13') },
    ]),
  )
  expect(incomingTitle(cards)).toBe('3条引用 · 2次转发')
})

it('names only the kinds there are, and nothing without any', () => {
  expect(
    incomingTitle(
      relationCards(withIncoming([{ type: 'quoted', entity: post('q', '1') }])),
    ),
  ).toBe('1条引用')
  expect(
    incomingTitle(
      relationCards(withIncoming([{ type: 'reposted', entity: account }])),
    ),
  ).toBe('1次转发')
  expect(incomingTitle(relationCards(withIncoming([])))).toBe('')
})

it('counts neither what the post itself quotes nor a card seen twice', () => {
  const cards = relationCards(
    withIncoming(
      [
        { type: 'quoted', entity: post('q', '11') },
        // The same quoting post as in the snapshot: one card.
        { type: 'quoted', entity: post('q', '11') },
      ],
      [{ source: 'post', target: 'quoted', type: 'quoted' }],
      [root, post('quoted', '5')],
    ),
  )
  expect(cards.filter((card) => card.outgoing)).toHaveLength(1)
  expect(incomingTitle(cards)).toBe('1条引用')
})

it('leaves incoming cards out of a list row', () => {
  const quoted = withIncoming(
    [{ type: 'quoted', entity: post('q', '11') }],
    [{ source: 'post', target: 'quoted', type: 'quoted' }],
    [root, post('quoted', '5')],
  )
  expect(relationCards(quoted).map((card) => card.outgoing)).toEqual([
    true,
    false,
  ])
  expect(
    relationCards(quoted, { compact: true }).map((card) => card.outgoing),
  ).toEqual([true])
})
