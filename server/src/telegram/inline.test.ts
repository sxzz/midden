import { afterEach, expect, test } from 'vitest'
import { newId } from '#db/id.ts'
import { collections, library } from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { capture, entity, graph, libraryContext } from '#testing/library.ts'
import { adminPrincipal } from '#testing/principals.ts'
import { inlineCollections, inlineListing, inlineThumbnail } from './inline.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { AssetView, CollectionView, EntityView } from '#library/views.ts'

let ctx: AccountsContext | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

const asset = (extra: Partial<AssetView>): AssetView => ({
  id: 'a',
  position: 0,
  state: 'ready',
  sensitive: false,
  size: 1,
  kind: 'image',
  ...extra,
})
const AVATAR = 'https://pbs.twimg.com/profile_images/1/a_normal.jpg'
const account = (extra: Partial<EntityView> = {}): EntityView => ({
  key: 'author',
  type: 'x.profile',
  external_id: '1',
  data: {
    name: '山野记录',
    username: 'mountain_log',
    metadata: { description: '记录山里的\n日子' },
  },
  assets: [asset({ purpose: 'avatar', remote_url: AVATAR })],
  ...extra,
})
const profile = (extra: Partial<EntityView> = {}) =>
  ({
    id: 'p',
    url: 'https://x.com/mountain_log',
    text: '',
    assets: [],
    graph: {
      root: 'author',
      entities: [account(extra)],
      relations: [],
    },
  }) as unknown as CollectionView
const post = (extra: Partial<CollectionView> = {}, author = account()) =>
  ({
    id: 'c',
    url: 'https://x.com/mountain_log/status/1',
    text: '今天在山顶看到了云海\n风很大\n\n但很值得',
    author_name: '山野记录',
    published_at: '2026-11-24T12:00:00Z',
    assets: [],
    graph: {
      root: 'post',
      entities: [
        { key: 'post', type: 'x.post', external_id: '1', data: {} },
        author,
      ],
      relations: [{ source: 'post', type: 'authored_by', target: 'author' }],
    },
    ...extra,
  }) as unknown as CollectionView

test('an account and a post read apart in the list', () => {
  expect(inlineListing(profile(), 'X')).toEqual({
    title: '山野记录 @mountain_log · X账号',
    description: '记录山里的 日子',
  })
  expect(
    inlineListing(profile({ data: { username: 'mountain_log' } }), 'X'),
  ).toEqual({ title: '@mountain_log · X账号' })
  expect(inlineListing(post(), 'X')).toEqual({
    title: '山野记录：今天在山顶看到了云海',
    description: '2026年11月24日 · 风很大 但很值得',
  })
  // No text: what media it has.
  const photos = [
    asset({}),
    asset({ id: 'b' }),
    asset({ id: 'v', kind: 'video' }),
  ]
  expect(inlineListing(post({ text: '', assets: photos }), 'X')).toEqual({
    title: '山野记录：2张图片、1个视频',
    description: '2026年11月24日',
  })
  expect(
    inlineListing(
      post({ text: '', author_name: '', published_at: undefined }),
      'X',
    ),
  ).toEqual({ title: '动态' })
})

test('a result’s picture is one Telegram can fetch', () => {
  ctx = testContext()
  const p = { ctx }
  // An account: its avatar, at a small size where it is the upload.
  expect(inlineThumbnail(p, profile())).toBe(AVATAR)
  const upload = 'https://pbs.twimg.com/profile_images/1/a.jpg'
  const full = asset({
    purpose: 'avatar',
    url: 'https://media.example.com/ab/cd/avatar',
    remote_url: upload,
  })
  expect(inlineThumbnail(p, profile({ assets: [full] }))).toBe(
    'https://pbs.twimg.com/profile_images/1/a_200x200.jpg',
  )
  // A post: its first image, small. X's own JPEG goes before the WebP
  // thumbnail here, and never the original.
  const r2 = 'https://media.example.com/ab/cd/thumb'
  const image = 'https://pbs.twimg.com/media/one?format=jpg&name=orig'
  expect(
    inlineThumbnail(
      p,
      post({
        assets: [asset({ platform: { url: image }, thumbnail_url: r2 })],
      }),
    ),
  ).toBe('https://pbs.twimg.com/media/one?format=jpg&name=360x360')
  // Elsewhere, the public media domain's thumbnail before the image.
  const large = 'https://media.example.com/ab/cd/image'
  expect(
    inlineThumbnail(
      p,
      post({ assets: [asset({ url: large, thumbnail_url: r2 })] }),
    ),
  ).toBe(r2)
  expect(inlineThumbnail(p, post({ assets: [asset({ url: large })] }))).toBe(
    large,
  )
  // A video by its still, small too.
  const still = 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/still.jpg'
  expect(
    inlineThumbnail(
      p,
      post({
        assets: [
          asset({
            kind: 'video',
            platform: { url: 'https://video.twimg.com/v.mp4', poster: still },
          }),
        ],
      }),
    ),
  ).toBe(
    'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/still?format=jpg&name=360x360',
  )
  // This server's own links are relative and expire: the author's avatar
  // stands in, as for a post without media.
  const local = asset({
    url: '/media/ab?s=1',
    thumbnail_url: '/media/cd?s=1',
  })
  expect(inlineThumbnail(p, post({ assets: [local] }))).toBe(AVATAR)
  expect(inlineThumbnail(p, post())).toBe(AVATAR)
  // Nothing fetchable at all: none.
  expect(
    inlineThumbnail(p, post({ assets: [local] }, account({ assets: [] }))),
  ).toBeUndefined()
})

test('a link is the one collection it names, as the web app’s search box finds it', () => {
  ctx = testContext()
  const id = newId()
  ctx.db
    .insert(collections)
    .values({
      id,
      platform: 'x',
      kind: 'post',
      externalId: '1860000000000000001',
      url: 'https://x.com/mountain_log/status/1860000000000000001',
      providerId: 'p',
    })
    .run()
  ctx.db
    .insert(library)
    .values({ collectionId: id, providerId: 'p', adapterId: 'x' })
    .run()
  const find = (text: string) =>
    inlineCollections({ ctx: ctx! }, adminPrincipal(ctx!.db), text)
  expect(
    find('https://d.fixupx.com/mountain_log/status/1860000000000000001/ja'),
  ).toEqual([id])
  expect(find('https://x.com/mountain_log/status/1860000000000000002')).toEqual(
    [],
  )
})

test('without words, the web app’s order: posts as published, accounts as saved; sort: as written', async () => {
  const published: Record<string, string> = {
    p1: '2026-01-01T00:00:00Z',
    p2: '2026-01-03T00:00:00Z',
    p3: '2026-01-02T00:00:00Z',
  }
  const made = libraryContext((req) => {
    const id = req.externalId
    const type = id.startsWith('p') ? 'fake.post' : 'fake.profile'
    return {
      text: id,
      graph: graph([entity('root', type, id)]),
      ...(published[id] ? { publishedAt: published[id] } : {}),
    }
  })
  ctx = made.ctx as AccountsContext
  const ids: Record<string, string> = {}
  for (const id of ['p1', 'p2', 'p3'])
    ids[id] = (await capture(ctx, `https://fake.test/p/${id}`)).collectionId
  for (const id of ['701', '702'])
    ids[id] = (await capture(ctx, `https://fake.test/u/${id}`)).collectionId
  // Captured again: updated last, saved first.
  await capture(ctx, 'https://fake.test/u/701')
  const names = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]))
  const find = (text: string) =>
    inlineCollections({ ctx: ctx! }, adminPrincipal(ctx!.db), text).map(
      (id) => names[id],
    )
  expect(find('type:post')).toEqual(['p2', 'p3', 'p1'])
  expect(find('type:profile')).toEqual(['702', '701'])
  expect(find('type:post sort:updated')).toEqual(['p3', 'p2', 'p1'])
  expect(find('type:post sort:published-asc')).toEqual(['p1', 'p3', 'p2'])
  expect(find('type:profile sort:updated')).toEqual(['701', '702'])
  // Not for this list: left out quietly, the default order kept.
  expect(find('type:post sort:followers')).toEqual(['p2', 'p3', 'p1'])
  expect(find('type:profile sort:published')).toEqual(['702', '701'])
})
