import { expect, it } from 'vitest'
import { profileHandle } from './captures'
import { linkedAccount } from './linked-account'
import { relationCards, threadCards } from './post-relations'
import { collection, entity } from './testing/api'

// Threads' own parts of the app: a post's author's thread, the account a
// profile links on the other platform, a profile link's handle.

const at = (minute: number) =>
  `2026-06-01T10:${String(minute).padStart(2, '0')}:00.000Z`
const member = (id: string, minute: number, saved = true) =>
  entity({
    key: `thread_${id}`,
    type: 'threads.post',
    external_id: id,
    context_only: true,
    data: { text: '', shortcode: `C${id}`, published_at: at(minute) },
    ...(saved
      ? { saved_collection_id: `saved-${id}`, saved_text: `post ${id}` }
      : {}),
  })
// The post at 10:20, two of its thread before it and two after, listed by
// the server in another order than their times.
const threaded = collection({
  id: 'focus',
  graph: {
    root: 'post',
    entities: [
      entity({
        key: 'post',
        type: 'threads.post',
        external_id: '20',
        data: { text: 'focus', published_at: at(20) },
      }),
      member('30', 30),
      member('10', 10),
      member('25', 25, false),
      member('15', 15),
    ],
    relations: ['30', '10', '25', '15'].map((id) => ({
      source: 'post',
      target: `thread_${id}`,
      type: 'thread',
    })),
  },
})

it('orders the author’s thread around a post by time, either side of it', () => {
  const { before, after } = threadCards(threaded)
  expect(before.map((card) => card.text)).toEqual(['post 10', 'post 15'])
  expect(after.map((card) => card.text)).toEqual(['动态25', 'post 30'])
  // Saved, it links here; else to the post on Threads.
  expect(before[0]!.href).toBe('/collection/saved-10')
  expect(after[0]).toMatchObject({
    href: 'https://www.threads.com/t/C25',
    external: true,
    text: '动态25',
  })
})

it('keeps the thread out of the cards under the post and out of list rows', () => {
  expect(
    relationCards(threaded).filter((card) => card.type !== 'thread'),
  ).toEqual([])
  expect(relationCards(threaded, { compact: true })).toEqual([])
})

const profile = (linked?: Parameters<typeof entity>[0]) =>
  collection({
    graph: {
      root: 'author',
      entities: [
        entity({
          key: 'author',
          type: 'threads.profile',
          external_id: '9001',
          data: { username: 'orla.fixture' },
        }),
      ],
      relations: [],
    },
    ...(linked ? { linked_account: entity(linked) } : {}),
  })

it('links a profile to its account on the other platform, saved or not', () => {
  expect(
    linkedAccount(
      profile({
        key: 'linked_account',
        type: 'instagram.profile',
        external_id: 'handle:orla.fixture',
        data: { username: 'orla.fixture' },
      }),
    ),
  ).toEqual({
    type: 'instagram.profile',
    label: 'Instagram账号',
    handle: '@orla.fixture',
    href: 'https://www.instagram.com/orla.fixture/',
    external: true,
  })
  expect(
    linkedAccount(
      profile({
        key: 'linked_account',
        type: 'threads.profile',
        external_id: '9002',
        saved_collection_id: 'saved-threads',
        data: { username: 'orla.writes' },
      }),
    ),
  ).toMatchObject({
    label: 'Threads账号',
    handle: '@orla.writes',
    href: '/collection/saved-threads',
    external: false,
  })
  expect(linkedAccount(profile())).toBeUndefined()
  expect(
    linkedAccount(
      profile({ key: 'linked_account', type: 'instagram.profile', data: {} }),
    ),
  ).toBeUndefined()
})

it('reads a Threads profile link’s handle without its @', () => {
  expect(profileHandle('https://www.threads.com/@orla.fixture')).toBe(
    '@orla.fixture',
  )
  expect(profileHandle('https://www.instagram.com/orla.fixture/')).toBe(
    '@orla.fixture',
  )
})
