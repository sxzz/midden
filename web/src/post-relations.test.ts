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

it('gives an article’s embedded post a card of its own, and a link to X without one', () => {
  const embedded = post('e1', '77')
  const shown = withIncoming(
    [],
    [
      { source: 'post', target: 'e1', type: 'embedded' },
      { source: 'post', target: 'q1', type: 'quoted' },
    ],
    [root, embedded, post('q1', '11')],
  )
  const [card, ...rest] = relationCards(shown, { embedded: '77' })
  expect(rest).toEqual([])
  expect(card).toMatchObject({
    type: 'embedded',
    outgoing: true,
    text: 'e1',
    href: expect.stringContaining('saved-e1'),
  })
  // The article's embeds never show among what the post quotes.
  expect(relationCards(shown).map((item) => item.type)).toEqual(['quoted'])
  expect(relationCards(shown, { embedded: '88' })[0]).toMatchObject({
    text: '动态88',
    href: 'https://x.com/x/status/88',
    external: true,
  })
})

it('names a quoted post that publishes an article by its summary', () => {
  const quoted = entity({
    key: 'q',
    type: 'x.post',
    external_id: '5',
    saved_collection_id: 'saved-q',
    saved_text: 'https://x.com/i/article/999',
    saved_summary: '作者：[文章] 山中笔记',
  })
  const [card] = relationCards(
    withIncoming(
      [],
      [{ source: 'post', target: 'q', type: 'quoted' }],
      [root, quoted],
    ),
  )
  expect(card?.text).toBe('作者：[文章] 山中笔记')
  const authored = relationCards(
    withIncoming(
      [],
      [
        { source: 'post', target: 'q', type: 'quoted' },
        { source: 'q', target: 'a', type: 'authored_by' },
      ],
      [
        root,
        quoted,
        entity({ key: 'a', type: 'x.profile', data: { name: '作者' } }),
      ],
    ),
  )[0]
  expect(authored?.text).toBe('[文章] 山中笔记')
})

it('shows the post a Telegram post replies to, saved or by its link', () => {
  const telegramRoot = entity({
    key: 'post',
    type: 'telegram.post',
    external_id: '1500000001:7',
  })
  const replied = (saved: boolean) =>
    entity({
      key: 'replied',
      type: 'telegram.post',
      external_id: '1500000001:5',
      context_only: true,
      data: { text: '' },
      ...(saved
        ? { saved_collection_id: 'saved-5', saved_text: 'When is high tide?' }
        : {}),
    })
  const graph = (saved: boolean) =>
    withIncoming(
      [],
      [{ source: 'post', target: 'replied', type: 'replied' }],
      [telegramRoot, replied(saved)],
    )
  expect(relationCards(graph(true))).toMatchObject([
    {
      type: 'replied',
      outgoing: true,
      text: 'When is high tide?',
      href: expect.stringContaining('saved-5'),
      external: false,
    },
  ])
  // Not saved (yet): its number in the channel, linking to Telegram.
  expect(relationCards(graph(false))).toMatchObject([
    {
      text: '动态 #5',
      href: 'https://t.me/c/1500000001/5',
      external: true,
    },
  ])
})

it('shows a media-only quoted post without the summary’s media markers', () => {
  const quoted = entity({
    key: 'q',
    type: 'x.post',
    external_id: '6',
    saved_collection_id: 'saved-q',
    saved_text: '',
    saved_summary: '作者：[图片][视频]',
    assets: [{ id: 'm1' } as never],
  })
  const [card] = relationCards(
    withIncoming(
      [],
      [
        { source: 'post', target: 'q', type: 'quoted' },
        { source: 'q', target: 'a', type: 'authored_by' },
      ],
      [
        root,
        quoted,
        entity({ key: 'a', type: 'x.profile', data: { name: '作者' } }),
      ],
    ),
  )
  expect(card?.text).toBe('')
})

it('draws no card for the post a Telegram forward reposts, which it copies', () => {
  const forward = entity({
    key: 'post',
    type: 'telegram.post',
    external_id: '1500000001:9',
    data: { text: 'Spring tide', forwarded_from: { name: 'Tide Office' } },
  })
  const original = entity({
    key: 'original',
    type: 'telegram.post',
    external_id: '1500000003:88',
    saved_collection_id: 'saved-original',
    data: { text: '' },
  })
  const cards = relationCards(
    withIncoming(
      [],
      [{ source: 'post', target: 'original', type: 'reposted' }],
      [forward, original],
    ),
  )
  expect(cards).toEqual([])
  // The post it reposts lists the forward as a repost of it.
  expect(
    incomingTitle(
      relationCards(
        withIncoming(
          [
            {
              type: 'reposted',
              entity: { ...forward, saved_collection_id: 'f' },
            },
          ],
          [],
          [{ ...original, key: 'post' }],
        ),
      ),
    ),
  ).toBe('1次转发')
})

/** A saved post quoting `next` in turn, as the server nests it. */
const quoting = (
  key: string,
  id: string,
  next?: ReturnType<typeof entity>,
  type: 'quoted' | 'replied' = 'quoted',
) => ({
  ...post(key, id),
  saved_author: entity({
    key: `${key}-author`,
    type: 'x.profile',
    data: { name: `作者${id}`, username: `a${id}` },
  }),
  ...(next ? { saved_reference: { type, entity: next } } : {}),
})

/** The cards down a chain, by text, and what the last says of the rest. */
function chain(card: ReturnType<typeof relationCards>[number] | undefined) {
  const texts: string[] = []
  let last = card
  for (let c = card; c; c = c.nested) {
    texts.push(c.text)
    last = c
  }
  return { texts, more: last?.more }
}

it('nests a quote’s own quotes three cards deep, then links to the rest', () => {
  // 1 quotes 2, which quotes 3, … down to 6.
  const top = quoting(
    'q2',
    '2',
    quoting(
      'q3',
      '3',
      quoting('q4', '4', quoting('q5', '5', quoting('q6', '6'))),
    ),
  )
  const make = (compact: boolean) =>
    relationCards(
      withIncoming(
        [],
        [{ source: 'post', target: 'q2', type: 'quoted' }],
        [root, top],
      ),
      { compact },
    )[0]
  // The post's quote, its quote and that one's: three cards; the third
  // says only that its post quotes one more.
  expect(chain(make(false))).toEqual({
    texts: ['q2', 'q3', 'q4'],
    more: 'quoted',
  })
  const second = make(false)!.nested!
  expect(second.author).toMatchObject({ name: '作者3', handle: 'a3' })
  expect(second.href).toBe('/collection/saved-q3')
  // A list row nests the same way.
  expect(chain(make(true)).texts).toEqual(['q2', 'q3', 'q4'])
})

it('stops a cycle of quotes before a post comes round again', () => {
  // 1 quotes 2, which quotes 1: the card for 2 holds nothing.
  const back = quoting('again', '1')
  const cards = relationCards(
    withIncoming(
      [],
      [{ source: 'post', target: 'q', type: 'quoted' }],
      [root, quoting('q', '2', back)],
    ),
  )
  expect(chain(cards[0])).toEqual({ texts: ['q'], more: undefined })
  // 2 quotes 3, which quotes 2.
  const loop = relationCards(
    withIncoming(
      [],
      [{ source: 'post', target: 'q', type: 'quoted' }],
      [root, quoting('q', '2', quoting('r', '3', quoting('q', '2')))],
    ),
  )
  expect(chain(loop[0]).texts).toEqual(['q', 'r'])
})

it('nests a Telegram reply’s own reply; incoming cards never nest', () => {
  const tg = (key: string, id: string, next?: ReturnType<typeof entity>) => ({
    ...quoting(key, id, next, 'replied'),
    type: 'telegram.post',
  })
  const cards = relationCards(
    collection({
      graph: {
        root: 'post',
        entities: [
          { ...root, type: 'telegram.post', external_id: '100:3' },
          tg('replied', '100:2', tg('first', '100:1')),
        ],
        relations: [{ source: 'post', target: 'replied', type: 'replied' }],
      },
      incoming_relations: [
        { type: 'quoted', entity: quoting('in', '7', quoting('x', '8')) },
      ],
    }),
  )
  const replied = cards.find((card) => card.type === 'replied')!
  expect(replied.nested).toMatchObject({ type: 'replied', text: 'first' })
  expect(cards.find((card) => !card.outgoing)?.nested).toBeUndefined()
})

it('gives each card its post’s poll, at every level', () => {
  const choices = [{ label: '山里' }, { label: '海边' }]
  const counts = { poll_votes_1: 3, poll_votes_2: 1 }
  const saved_poll = {
    data: { poll: { choices, question: '周末去哪？' }, ...counts },
    observed_at: '2026-11-20T00:00:00Z',
  }
  const [card] = relationCards(
    withIncoming(
      [],
      [{ source: 'post', target: 'quoted', type: 'quoted' }],
      [
        root,
        entity({
          key: 'quoted',
          type: 'x.post',
          external_id: '5',
          saved_collection_id: 'saved-quoted',
          // A Telegram poll without text: its summary is the question.
          saved_summary: '周末去哪？',
          saved_poll,
          saved_reference: {
            type: 'quoted',
            entity: entity({
              key: 'deep',
              type: 'x.post',
              external_id: '6',
              saved_collection_id: 'saved-deep',
              saved_text: '更里面的一条',
              saved_poll,
            }),
          },
        }),
      ],
    ),
  )
  expect(card?.poll?.total).toBe(4)
  expect(card?.poll?.choices.map((c) => c.share)).toEqual([0.75, 0.25])
  expect(card?.text).toBe('')
  expect(card?.nested?.poll?.total).toBe(4)
  expect(card?.nested?.text).toBe('更里面的一条')
})
