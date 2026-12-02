import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp } from 'vue'
import { asset, collection, entity } from '../testing/api'
import PhotoTags from './PhotoTags.vue'
import type { Entity } from '../api'
vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), resolve }) }
})
let unmount = () => {}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
})
function mount(photoTags: unknown, saved: Entity[] = []) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(PhotoTags, {
    collection: collection({
      assets: [asset({ id: 'a' }), asset({ id: 'b' }), asset({ id: 'c' })],
      graph: {
        root: 'post',
        relations: [],
        entities: [
          entity({
            key: 'post',
            type: 'x.post',
            data: { photo_tags: photoTags } as Entity['data'],
            saved_photo_tags: saved,
          }),
        ],
      },
    }),
  })
  app.mount(el)
  unmount = () => app.unmount()
  return el
}

it('puts everyone tagged in one line, once each, without item or count', () => {
  const el = mount([
    { position: 0, users: [{ username: 'alpha', id: '1', name: 'Alpha' }] },
    {
      position: 2,
      users: [
        { username: 'beta' },
        { username: 'ALPHA' },
        { username: 'gamma' },
      ],
    },
  ])
  const lines = el.querySelectorAll('.photo-tags')
  expect(lines).toHaveLength(1)
  expect(lines[0]!.textContent).toBe('@alpha、@beta、@gamma')
  expect(
    lines[0]!.querySelector('[role="img"]')?.getAttribute('aria-label'),
  ).toBe('照片圈人')
  const links = [...lines[0]!.querySelectorAll('a')]
  expect(links.map((a) => a.getAttribute('href'))).toEqual([
    'https://x.com/alpha',
    'https://x.com/beta',
    'https://x.com/gamma',
  ])
  expect(links[0]!.title).toBe('Alpha')
  expect(el.textContent).not.toMatch(/第\d项|\d人/)
})

it('shows nothing without tags, and skips what it cannot read', () => {
  expect(mount(undefined).querySelector('.photo-tags')).toBeNull()
  unmount()
  expect(mount([]).querySelector('.photo-tags')).toBeNull()
  unmount()
  const el = mount([
    null,
    { position: -1, users: [{ username: 'hidden' }] },
    { position: 0, users: [null, { username: '' }, { username: 'kept' }] },
  ])
  expect(el.querySelector('.photo-tags')?.textContent).toBe('@kept')
})

it('opens a tagged account saved here in the app, with its avatar', () => {
  const el = mount(
    [
      { position: 0, users: [{ username: 'Alpha', id: '1' }] },
      { position: 1, users: [{ username: 'beta', id: '2' }] },
    ],
    [
      entity({
        key: 'photo_tag_0',
        type: 'x.profile',
        external_id: '1',
        saved_collection_id: 'saved-alpha',
        // The handle as tagged, in another case than the account's own.
        data: { username: 'alpha' },
        assets: [
          asset({
            id: 'face',
            purpose: 'avatar',
            state: 'ready',
            mime: 'image/png',
            url: '/v1/assets/face?inline=1',
          }),
        ],
      }),
    ],
  )
  const line = el.querySelector('.photo-tags')!
  expect(line.textContent).toBe('@Alpha、@beta')
  const [alpha, beta] = [...line.querySelectorAll('a')]
  expect(alpha!.getAttribute('href')).toBe('/collection/saved-alpha')
  expect(alpha!.querySelector('img')?.getAttribute('src')).toBe(
    '/v1/assets/face?inline=1',
  )
  // Not saved: the platform's profile, and no avatar.
  expect(beta!.getAttribute('href')).toBe('https://x.com/beta')
  expect(beta!.querySelector('img')).toBeNull()
})
