import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp } from 'vue'
import { threadCards } from '../post-relations'
import { collection, entity } from '../testing/api'
import CollectionPost from './CollectionPost.vue'
import PostRelations from './PostRelations.vue'
import PostThread from './PostThread.vue'
import type { Collection } from '../api'

vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), resolve }) }
})

let unmount = () => {}
function mount(
  component: Parameters<typeof createVaporApp>[0],
  props: Record<string, unknown>,
) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(component, props)
  app.mount(el)
  unmount = () => app.unmount()
  return el
}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
})

const profile = (linked?: Collection['linked_account']) =>
  collection({
    url: 'https://www.threads.com/@orla.fixture',
    author_name: 'Orla',
    graph: {
      root: 'author',
      entities: [
        entity({
          key: 'author',
          type: 'threads.profile',
          external_id: '9001',
          data: { username: 'orla.fixture', name: 'Orla', metadata: {} },
        }),
      ],
      relations: [],
    },
    ...(linked ? { linked_account: linked } : {}),
  })

it('shows the Instagram account a Threads profile links, under its own', () => {
  const el = mount(CollectionPost, {
    collection: profile(
      entity({
        key: 'linked_account',
        type: 'instagram.profile',
        external_id: 'handle:orla.fixture',
        data: { username: 'orla.fixture' },
      }),
    ),
  })
  const link = el.querySelector<HTMLAnchorElement>('a.linked-account')!
  expect(link.textContent).toBe('Instagram账号 @orla.fixture↗')
  expect(link.getAttribute('href')).toBe(
    'https://www.instagram.com/orla.fixture/',
  )
  unmount()
  // Nothing said, nothing shown.
  expect(
    mount(CollectionPost, { collection: profile() }).querySelector(
      '.linked-account',
    ),
  ).toBeNull()
})

it('shows a Threads post’s topic and link card', () => {
  const el = mount(CollectionPost, {
    collection: collection({
      text: 'Read this',
      graph: {
        root: 'post',
        entities: [
          entity({
            key: 'post',
            type: 'threads.post',
            external_id: '20',
            data: {
              text: 'Read this',
              topic: { name: 'Gardening' },
              link_preview: {
                url: 'https://example.test/a',
                site_name: 'example.test',
                title: 'An example',
              },
            },
          }),
        ],
        relations: [],
      },
    }),
  })
  const topic = el.querySelector<HTMLAnchorElement>('a.topic')!
  expect(topic.textContent).toBe('Gardening')
  expect(topic.getAttribute('aria-label')).toBe('话题：Gardening')
  expect(topic.href).toBe(
    'https://www.threads.com/search?q=Gardening&serp_type=tags',
  )
  const card = el.querySelector<HTMLAnchorElement>('a.link-preview')!
  expect(card.href).toBe('https://example.test/a')
  expect(card.textContent).toContain('An example')
})

it('draws the author’s thread around the post as posts, joined by a line', () => {
  const member = (id: string, minute: number, saved = true) =>
    entity({
      key: `thread_${id}`,
      type: 'threads.post',
      external_id: id,
      data: {
        shortcode: `C${id}`,
        published_at: `2026-06-01T10:${minute}:00.000Z`,
      },
      ...(saved
        ? { saved_collection_id: `saved-${id}`, saved_text: `post ${id}` }
        : {}),
    })
  const threaded = collection({
    graph: {
      root: 'post',
      entities: [
        entity({
          key: 'post',
          type: 'threads.post',
          external_id: '20',
          data: { text: 'focus', published_at: '2026-06-01T10:20:00.000Z' },
        }),
        member('30', 30, false),
        member('10', 10),
        member('15', 15),
      ],
      relations: ['30', '10', '15'].map((id) => ({
        source: 'post',
        target: `thread_${id}`,
        type: 'thread',
      })),
    },
  })
  const { before, after } = threadCards(threaded)
  // Post 10 is read: a post of a list, whole, with its counts.
  const ten = collection({
    id: 'saved-10',
    text: 'The first of the thread.',
    published_at: '2026-06-01T10:10:00.000Z',
    graph: {
      root: 'post',
      entities: [
        entity({
          key: 'post',
          type: 'threads.post',
          external_id: '10',
          data: {
            text: 'The first of the thread.',
            replies: 3,
            reposts: 0,
            quotes: 1,
            likes: 1200,
          },
        }),
      ],
      relations: [],
    },
  })
  const el = mount(PostThread, {
    cards: before,
    posts: new Map([['saved-10', ten]]),
    side: 'before',
  })
  const rows = [...el.querySelectorAll<HTMLElement>('.thread-post')]
  expect(rows).toHaveLength(2)
  expect(rows[0]!.querySelector('a.head')!.getAttribute('href')).toBe(
    '/collection/saved-10',
  )
  expect(rows[0]!.querySelector('.preview')!.textContent).toBe(
    'The first of the thread.',
  )
  expect(rows[0]!.querySelector('.more')).toBeNull()
  expect(
    [...rows[0]!.querySelectorAll('.stats .stat')].map((n) => n.textContent),
  ).toEqual(['3 回复', '0 转发', '1 引用', '1,200 点赞'])
  // Post 15 is not read (yet): what the thread knows of it, linking to it.
  expect(rows[1]!.tagName).toBe('A')
  expect(rows[1]!.getAttribute('href')).toBe('/collection/saved-15')
  expect(rows[1]!.querySelector('.text')!.textContent).toBe('post 15')
  // Every post before the one opened leads down into the next.
  expect(rows.map((row) => row.className.includes('after:'))).toEqual([
    true,
    true,
  ])
  expect(rows.map((row) => row.className.includes('before:'))).toEqual([
    false,
    true,
  ])
  unmount()
  // After it, the thread goes on from the one opened; one not saved here
  // links to it on Threads.
  const later = mount(PostThread, {
    cards: after,
    posts: new Map(),
    side: 'after',
  })
  const [thirty] = later.querySelectorAll<HTMLElement>('.thread-post')
  expect(thirty!.getAttribute('href')).toBe('https://www.threads.com/t/C30')
  expect(thirty!.className).not.toContain('before:')
  expect(thirty!.className).not.toContain('after:')
  unmount()
  // Under the post's body, no thread card.
  expect(
    mount(PostRelations, { collection: threaded }).querySelector('.relations'),
  ).toBeNull()
})
