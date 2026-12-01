import { afterEach, expect, test } from 'vitest'
import {
  capture,
  entity,
  graph,
  image,
  libraryContext,
} from '#testing/library.ts'
import { deleteCollection } from './delete.ts'
import { listCollections } from './list.ts'
import { getCollection } from './read.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { FetchResponse } from '#platforms/protocol.ts'
import type { CollectionView, EntityView } from './views.ts'
import type { PhotoTags } from '@midden/shared'

let ctx: CaptureContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup(routes: Record<string, () => Partial<FetchResponse>>) {
  const made = libraryContext((req) => {
    const route = routes[req.externalId]
    if (!route) throw new Error(`no route for ${req.externalId}`)
    return route()
  })
  ctx = made.ctx
  return made.ctx
}

const post = (id: string) => `https://fake.test/p/${id}`
const profile = (id: string) => `https://fake.test/u/${id}`
const root = (c: CollectionView): EntityView =>
  c.graph!.entities.find((e) => e.key === c.graph!.root)!
const tagged = (c: CollectionView) =>
  (root(c).saved_photo_tags ?? []).map((e) => [
    e.data.username,
    e.saved_collection_id,
  ])

const tags: PhotoTags[] = [
  { position: 0, users: [{ username: 'ById', id: '42' }] },
  {
    position: 1,
    users: [
      { username: 'byhandle' },
      { username: 'stranger', id: '77' },
      // The same account again, on another photo.
      { username: 'BYID', id: '42' },
    ],
  },
]

const routes = {
  1: () => ({
    text: 'two photos',
    graph: graph([entity('root', 'fake.post', '1', { photo_tags: tags })]),
  }),
  2: () => ({
    text: 'one photo',
    graph: graph([
      entity('root', 'fake.post', '2', {
        photo_tags: [{ position: 0, users: [{ username: 'ByHandle' }] }],
      }),
    ]),
  }),
  // Saved under another handle now: found by its id.
  42: () => ({
    text: 'profile',
    graph: graph([
      entity('root', 'fake.profile', '42', { username: 'renamed' }),
    ]),
  }),
  // Tagged by handle only, with an avatar of its own.
  43: () => ({
    text: 'profile',
    resources: [image('avatar.jpg', { purpose: 'avatar' })],
    graph: graph([
      entity('root', 'fake.profile', '43', { username: 'ByHandle' }, [0]),
    ]),
  }),
}

test('links tagged users saved here, by id first and then by handle, with their avatar', async () => {
  const ctx = setup(routes)
  const tagging = await capture(ctx, post('1'))
  // Nobody saved yet: nothing to link.
  expect(root(getCollection(ctx, tagging.collectionId)).saved_photo_tags).toBe(
    undefined,
  )
  const byId = await capture(ctx, profile('42'))
  const byHandle = await capture(ctx, profile('43'))
  const detail = getCollection(ctx, tagging.collectionId)
  // Once each, as tagged first; the unknown account is left to the platform.
  expect(tagged(detail)).toEqual([
    ['ById', byId.collectionId],
    ['byhandle', byHandle.collectionId],
  ])
  const avatar = root(detail).saved_photo_tags![1]!.assets?.find(
    (a) => a.purpose === 'avatar',
  )
  expect(avatar?.state).toBe('ready')
  expect(root(detail).saved_photo_tags![0]!.assets ?? []).toEqual([])
  // No longer saved, no longer linked.
  deleteCollection(ctx.db, byId.collectionId)
  expect(tagged(getCollection(ctx, tagging.collectionId))).toEqual([
    ['byhandle', byHandle.collectionId],
  ])
})

test('resolves the tags of a whole list together', async () => {
  const ctx = setup(routes)
  const first = await capture(ctx, post('1'))
  const second = await capture(ctx, post('2'))
  const byHandle = await capture(ctx, profile('43'))
  const items = listCollections(ctx, { entityType: 'fake.post' }).items
  const of = (id: string) => tagged(items.find((c) => c.id === id)!)
  expect(of(first.collectionId)).toEqual([['byhandle', byHandle.collectionId]])
  expect(of(second.collectionId)).toEqual([['ByHandle', byHandle.collectionId]])
})

test('a handle two accounts go by now links neither', async () => {
  const ctx = setup({
    ...routes,
    44: () => ({
      text: 'profile',
      graph: graph([
        entity('root', 'fake.profile', '44', { username: 'byhandle' }),
      ]),
    }),
  })
  const tagging = await capture(ctx, post('2'))
  await capture(ctx, profile('43'))
  await capture(ctx, profile('44'))
  expect(tagged(getCollection(ctx, tagging.collectionId))).toEqual([])
})
