import { describe, expect, it } from 'vitest'
import {
  previewURL,
  safeURL,
  type Asset,
  type Collection,
  type Entity,
} from './api'
import {
  collectionTime,
  contradictionText,
  groupCollections,
  ignoredText,
  keptMark,
  keptStatus,
  listSort,
  present,
  removedLabel,
  restoreLabel,
  searchTerms,
  sourceStateNotice,
  tightParts,
  unavailableNote,
  warningList,
} from './presentation'
import { richContext, richText } from './rich-text'
import { shareSlug } from './share'
import { asset, collection, entity } from './testing/api'
it('keeps captionless social posts empty without using their author summary', () => {
  for (const type of ['x.post', 'instagram.post']) {
    const a = collection({
      id: 'captionless',
      url: 'https://example.test/post',
      observed_at: '2026-10-11T00:00:00Z',
      revision_id: 'r1',
      assets: [],
      text: '',
      summary: '作者：图片或视频',
      author_name: '作者',
      graph: {
        root: 'post',
        entities: [entity({ key: 'post', type })],
        relations: [],
      },
    })
    expect(present(a).body).toBe('')
    expect(present({ ...a, text: ' \n ' }).body).toBe('')
    expect(present({ ...a, text: '原帖正文' }).body).toBe('原帖正文')
  }
})
it('presents Instagram profiles, comments, dotted mentions, and absent counts', () => {
  const a = collection({
    id: 'instagram-post',
    url: 'https://www.instagram.com/p/C/',
    observed_at: '2026-10-01T00:00:00Z',
    revision_id: 'r1',
    assets: [],
    text: 'Hello @fixture.name',
    graph: {
      root: 'post',
      relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
      entities: [
        entity({
          key: 'post',
          type: 'instagram.post',
          data: { text: 'Hello @fixture.name', replies: 0, likes: 3 },
        }),
        entity({
          key: 'author',
          type: 'instagram.profile',
          external_id: '77',
          saved_collection_id: 'saved-profile',
          data: {
            username: 'fixture.name',
            name: 'Instagram Fixture',
            metadata: {
              description: 'Bio',
              protected: true,
              followers: 5,
              following: 2,
              statuses: 1,
            },
          },
        }),
      ],
    },
  })
  const presentation = present(a)
  expect(presentation.name).toBe('Instagram Fixture')
  expect(presentation.locked).toBe(true)
  expect(presentation.profileCollectionId).toBe('saved-profile')
  expect(presentation.stats?.items).toEqual([
    { label: '评论', value: '0' },
    { label: '点赞', value: '3' },
  ])
  expect(
    richText(a.text, richContext(a)).map(({ text, href }) => ({ text, href })),
  ).toEqual([
    { text: 'Hello ', href: undefined },
    { text: '@fixture.name', href: '/collection/saved-profile' },
  ])
  const profile = { ...a, text: 'Bio', graph: { ...a.graph!, root: 'author' } }
  expect(present(profile).body).toBe('Bio')
  expect(present(profile).stats?.items.map((item) => item.label)).toEqual([
    '关注者',
    '正在关注',
    '动态',
  ])
  a.graph!.entities[0]!.data = { text: 'Hello' }
  expect(present(a).stats).toBeUndefined()
})
it('does not expose executable original URLs', () => {
  expect(safeURL('javascript:alert(1)')).toBeUndefined()
  expect(safeURL('https://example.test/post')).toBe('https://example.test/post')
})
it('uses the revision profile snapshot', () => {
  const a = collection({
    text: 'text',
    author_name: 'Saved name',
    graph: {
      root: 'p',
      relations: [{ source: 'p', target: 'u', type: 'authored_by' }],
      entities: [
        entity({ key: 'p', type: 'x.post', data: {} }),
        entity({
          key: 'u',
          type: 'x.profile',
          data: { username: 'saved_handle' },
        }),
      ],
    },
  })
  expect(present(a).handle).toBe('saved_handle')
})
const xPost = (data: Entity['data'], metadata: Entity['data'][string]) =>
  collection({
    text: 'text',
    graph: {
      root: 'p',
      relations: [{ source: 'p', target: 'u', type: 'authored_by' }],
      entities: [
        entity({ key: 'p', type: 'x.post', data }),
        entity({
          key: 'u',
          type: 'x.profile',
          data: { username: 'handle', metadata },
        }),
      ],
    },
  })
it('counts the account only where the account is the subject', () => {
  const metadata = { followers: 1234, likes: 56 }
  expect(present(xPost({}, metadata)).stats).toBeUndefined()
  const profile: Collection = {
    ...xPost({}, metadata),
    graph: {
      root: 'u',
      relations: [],
      entities: [
        entity({
          key: 'u',
          type: 'x.profile',
          data: { username: 'handle', metadata },
        }),
      ],
    },
  }
  expect(present(profile).stats).toEqual({
    label: '账号统计',
    items: [
      { label: '关注者', value: '1,234' },
      { label: '喜欢过', value: '56' },
    ],
  })
})
it('counts a post from the post, keeping zero and dropping non-counts', () => {
  const a = xPost(
    { replies: 0, reposts: 12, likes: 3456, bookmarks: -1, quotes: 1.5 },
    { followers: 1234, likes: 56 },
  )
  expect(present(a).stats).toEqual({
    label: '动态统计',
    items: [
      { label: '回复', value: '0' },
      { label: '转发', value: '12' },
      { label: '点赞', value: '3,456' },
    ],
  })
})
it('shows an X post’s views after its other counts', () => {
  expect(present(xPost({ views: 1200, likes: 3 }, {})).stats?.items).toEqual([
    { label: '点赞', value: '3' },
    { label: '浏览', value: '1,200' },
  ])
})
it('counts each revision from the entity data it was handed', () => {
  const likes = (value: number) => present(xPost({ likes: value }, {})).stats
  expect(likes(3)?.items).toEqual([{ label: '点赞', value: '3' }])
  expect(likes(9)?.items).toEqual([{ label: '点赞', value: '9' }])
})
it('details the post from its own record', () => {
  const a = xPost(
    { published_at: '2026-09-28T02:00:00Z', edited_at: '2026-09-28T03:00:00Z' },
    {},
  )
  expect(present(a).details.map((d) => [d.key, d.label])).toEqual([
    ['published', '发布于'],
    ['edited', '已编辑'],
    ['uuid', 'UUID'],
  ])
})
it('buckets the collection by when it was saved', () => {
  const now = new Date(2026, 8, 29, 12, 0)
  const at = (y: number, m: number, d: number) =>
    collection({
      id: `${y}-${m}-${d}`,
      saved_at: new Date(y, m, d, 9).toISOString(),
    })
  const groups = groupCollections(
    [at(2026, 8, 29), at(2026, 8, 28), at(2026, 8, 12), at(2025, 10, 3)],
    now,
  )
  expect(groups.map((g) => g.label)).toEqual([
    '今天',
    '昨天',
    '9月',
    '2025年11月',
  ])
  expect(groups[0].items).toHaveLength(1)
})
it('dates and groups a list by the time it is ordered by', () => {
  const item = {
    observed_at: '2026-09-29T09:00:00Z',
    saved_at: '2026-03-01T09:00:00Z',
    published_at: '2025-11-03T09:00:00Z',
  } as Collection
  expect(collectionTime(item, 'published')).toBe(item.published_at)
  expect(collectionTime(item, 'saved')).toBe(item.saved_at)
  expect(collectionTime(item, 'updated')).toBe(item.observed_at)
  // Without a time of its own a row falls back to its newest capture.
  const bare = { observed_at: item.observed_at } as Collection
  expect(collectionTime(bare, 'saved')).toBe(item.observed_at)
  expect(collectionTime(bare, 'published')).toBe(item.observed_at)
  const now = new Date('2026-10-15T12:00:00Z')
  const label = (sort: string) => groupCollections([item], now, sort)[0]?.label
  expect(label('published')).toBe('2025年11月')
  expect(label('saved')).toBe('3月')
  expect(label('updated')).toBe('9月')
})
it('orders posts by posting time and accounts by when they were added', () => {
  expect(listSort('')).toBe('published')
  expect(
    listSort(
      'entity_type=x.profile,instagram.profile,threads.profile,telegram.profile',
    ),
  ).toBe('saved')
  expect(listSort('sort=storage')).toBe('storage')
  expect(listSort('entity_type=x.profile&sort=updated')).toBe('updated')
  // Counts order accounts; on posts the server reads the update time.
  expect(listSort('entity_type=x.profile&sort=followers')).toBe('followers')
  expect(listSort('tab=profile&sort=following')).toBe('following')
  expect(listSort('sort=followers')).toBe('updated')
  expect(listSort('tab=post&sort=following')).toBe('updated')
})
it('folds search terms as the server does', () => {
  expect(searchTerms('q=%20Cat%20ＰＩＬＬＯＷ%20cat')).toEqual([
    'pillow',
    'cat',
  ])
})
it('orders search results by relevance unless asked otherwise', () => {
  expect(listSort('q=cat')).toBe('relevance')
  expect(listSort('q=cat&tab=profile')).toBe('relevance')
  expect(listSort('q=cat&sort=published')).toBe('published')
  expect(listSort('q=%20&sort=relevance')).toBe('published')
  expect(listSort('sort=relevance&tab=profile')).toBe('saved')
  shareSlug.value = 'abc'
  expect(listSort('q=cat')).toBe('relevance')
  expect(listSort('sort=relevance')).toBe('published')
  shareSlug.value = ''
  // Tiers run across time, so results are not grouped by it.
  const items = [
    collection({ id: 'a', observed_at: '2026-09-29T09:00:00Z' }),
    collection({ id: 'b', observed_at: '2025-01-01T09:00:00Z' }),
  ]
  expect(groupCollections(items, new Date(), 'relevance')).toEqual([
    { label: '搜索结果', items },
  ])
})
it('lists by count without time groups', () => {
  const items = [
    collection({ id: 'a', observed_at: '2026-09-29T09:00:00Z' }),
    collection({ id: 'b', observed_at: '2025-01-01T09:00:00Z' }),
  ]
  for (const sort of ['followers', 'following'])
    expect(groupCollections(items, new Date(), sort)).toEqual([
      { label: '全部收藏', items },
    ])
})
it('orders a public list only by times the owner shares', () => {
  shareSlug.value = 'slug'
  try {
    expect(listSort('')).toBe('published')
    expect(
      listSort(
        'entity_type=x.profile,instagram.profile,threads.profile,telegram.profile',
      ),
    ).toBe('updated')
    expect(listSort('sort=updated')).toBe('updated')
    expect(listSort('sort=storage')).toBe('published')
    expect(listSort('entity_type=x.profile&sort=saved')).toBe('updated')
    expect(listSort('entity_type=x.profile&sort=followers')).toBe('followers')
    expect(listSort('sort=following')).toBe('updated')
  } finally {
    shareSlug.value = ''
  }
})
it('shows warnings as written, once each', () => {
  expect(
    warningList([
      '部分资源类型不支持或资源数量超过限制',
      '部分资源类型不支持或资源数量超过限制',
      '动态获取中断。',
    ]),
  ).toEqual(['部分资源类型不支持或资源数量超过限制', '动态获取中断。'])
})

const xProfile = (description?: string): Collection => ({
  ...xPost({}, {}),
  id: '06a4fde7-5a04-4c6f-b9e7-9cc99485900d',
  revision_id: 'different-revision',
  text: '@handle\nBio mentions @friend',
  graph: {
    root: 'u',
    relations: [],
    entities: [
      entity({
        key: 'u',
        type: 'x.profile',
        external_id: '1234567890123456789',
        data: { username: 'handle', metadata: { description } },
      }),
    ],
  },
})
it('names the platform of an author or account, and links a profile to it there', () => {
  // A post's author: its platform, and no link of the account's own.
  expect(present(xPost({}, {}))).toMatchObject({
    platform: 'x',
    platformURL: undefined,
  })
  // A profile links to its page on the platform, by its handle.
  expect(present(xProfile())).toMatchObject({
    platform: 'x',
    platformURL: 'https://x.com/handle',
  })
  // A private Telegram channel, without a handle: by its id.
  const channel = collection({
    url: 'https://t.me/c/1000000001',
    graph: {
      root: 'c',
      relations: [],
      entities: [
        entity({
          key: 'c',
          type: 'telegram.profile',
          external_id: '1000000001',
          data: { name: '合成频道' },
        }),
      ],
    },
  })
  expect(present(channel)).toMatchObject({
    platform: 'telegram',
    handle: undefined,
    platformURL: 'https://t.me/c/1000000001',
  })
})
it('shows the saved bio without the synthetic handle prefix', () => {
  expect(present(xProfile('Actual bio with @handle')).body).toBe(
    'Actual bio with @handle',
  )
  // No bio shows no bio, not a placeholder.
  expect(present(xProfile('')).body).toBe('')
  expect(present(xProfile()).body).toBe('Bio mentions @friend')
  expect(
    present({ ...xProfile(), text: '@handle is part of this bio' }).body,
  ).toBe('@handle is part of this bio')
})
it('shows the exact profile UID and collection UUID in metadata', () => {
  const profile = xProfile()
  expect(present(profile).details).toEqual([
    { key: 'uid', label: 'UID', value: '1234567890123456789' },
    { key: 'uuid', label: 'UUID', value: profile.id },
  ])
  const post = {
    ...xPost({}, {}),
    id: 'post-collection',
    revision_id: 'post-revision',
  }
  expect(present(post).details).toEqual([
    { key: 'uuid', label: 'UUID', value: 'post-collection' },
  ])
  expect(present(post).body).toBe('text')
})
it('names the known language beside the UID and UUID', () => {
  const profile = { ...xProfile(), lang: 'ja' }
  expect(present(profile).details).toEqual([
    { key: 'lang', label: '语言', value: '日语' },
    { key: 'uid', label: 'UID', value: '1234567890123456789' },
    { key: 'uuid', label: 'UUID', value: profile.id },
  ])
  const post = { ...xPost({}, {}), id: 'post-collection', lang: 'zh-Hant' }
  expect(present(post).details.map((d) => [d.key, d.value])).toEqual([
    ['lang', '繁体中文'],
    ['uuid', 'post-collection'],
  ])
  // A collection of no known kind says it too.
  expect(
    present(collection({ id: 'generic', lang: 'en' })).details,
  ).toContainEqual({ key: 'lang', label: '语言', value: '英语' })
})

it('links saved mention identities in-app and others to X, never e-mails', () => {
  const collection = xProfile()
  collection.graph!.entities.push(
    entity({
      key: 'friend',
      type: 'x.profile',
      data: { username: 'Friend' },
      saved_collection_id: 'friend-id',
    }),
    entity({
      key: 'unknown',
      type: 'x.profile',
      data: { username: 'unknown' },
    }),
  )
  expect(
    richText(
      'Hello @FRIEND! @unknown mail@friend.test',
      richContext(collection),
    ).map(({ text, href }) => ({ text, href })),
  ).toEqual([
    { text: 'Hello ', href: undefined },
    { text: '@FRIEND', href: '/collection/friend-id' },
    { text: '! ', href: undefined },
    { text: '@unknown', href: 'https://x.com/unknown' },
    { text: ' mail@friend.test', href: undefined },
  ])
})
it('reads the author as last seen, or as captured on request', () => {
  const a = xPost({}, { protected: false })
  const author = a.graph!.entities[1]!
  author.data.name = 'Old name'
  author.current = {
    id: 'v2',
    data: {
      name: 'New name',
      username: 'renamed',
      metadata: { protected: true },
    },
  }
  // A capture made while the account was public still shows its current lock.
  const latest = present({ ...a, author_name: 'Old name' })
  expect([latest.name, latest.handle, latest.locked]).toEqual([
    'New name',
    'renamed',
    true,
  ])
  expect(latest.profileChanged).toBe(true)
  const captured = present(a, { captured: true })
  expect([captured.name, captured.handle, captured.locked]).toEqual([
    'Old name',
    'handle',
    false,
  ])
})
it('offers the captured profile only when it would look different', () => {
  const avatar = (id: string, sha256?: string, sensitive = false) =>
    asset({
      id,
      url: `/v1/assets/${id}?inline=1`,
      purpose: 'avatar',
      sha256,
      sensitive,
    })
  const changed = (
    captured: Partial<Entity>,
    current: NonNullable<Entity['current']>,
  ) => {
    const a = xPost({}, { protected: false, followers: 1 })
    Object.assign(a.graph!.entities[1]!, captured, { current })
    return present(a).profileChanged
  }
  const data = { username: 'handle', metadata: { protected: false } }
  // Counts and other unseen fields changed, nothing a reader sees.
  expect(
    changed(
      {},
      {
        id: 'v2',
        data: { ...data, metadata: { protected: false, followers: 9 } },
      },
    ),
  ).toBe(false)
  expect(changed({}, { id: 'v2', data: { ...data, name: 'New' } })).toBe(true)
  expect(
    changed({}, { id: 'v2', data: { ...data, username: 'renamed' } }),
  ).toBe(true)
  expect(
    changed({}, { id: 'v2', data: { ...data, metadata: { protected: true } } }),
  ).toBe(true)
  // The same image saved twice is the same avatar.
  expect(
    changed(
      { assets: [avatar('a1', 'same')] },
      { id: 'v2', data, assets: [avatar('a2', 'same')] },
    ),
  ).toBe(false)
  expect(
    changed(
      { assets: [avatar('a1', 'old')] },
      { id: 'v2', data, assets: [avatar('a2', 'new')] },
    ),
  ).toBe(true)
  expect(
    changed(
      { assets: [avatar('a1')] },
      { id: 'v2', data, assets: [avatar('a2')] },
    ),
  ).toBe(true)
  // A newer version without an avatar keeps the captured one.
  expect(changed({ assets: [avatar('a1', 'old')] }, { id: 'v2', data })).toBe(
    false,
  )
  // A sensitive avatar is never shown in a header.
  expect(
    changed({}, { id: 'v2', data, assets: [avatar('a2', 'new', true)] }),
  ).toBe(false)
})
it('offers the captured profile for related authors that look different', () => {
  const author = entity({
    key: 'quote-author',
    type: 'x.profile',
    data: { name: 'Old' },
    current: { id: 'v2', data: { name: 'New' } },
  })
  const a = xPost({}, {})
  a.graph!.entities.push(entity({ key: 'quote', type: 'x.post' }), author)
  a.graph!.relations.push(
    { source: 'p', target: 'quote', type: 'quoted' },
    { source: 'quote', target: 'quote-author', type: 'authored_by' },
  )
  expect(present(a).profileChanged).toBe(true)
  const incoming = xPost({}, {})
  incoming.incoming_relations = [
    {
      type: 'quoted',
      entity: entity({ key: 'source', type: 'x.post' }),
      author,
    },
  ]
  expect(present(incoming).profileChanged).toBe(true)
  // Nothing on an account's own page reads as another version.
  const profile = xProfile()
  profile.graph!.entities.push(author)
  expect(present(profile).profileChanged).toBe(false)
})
it('locks by the profile', () => {
  expect(present(xPost({}, { protected: true })).locked).toBe(true)
  expect(present(xPost({}, { protected: false })).locked).toBe(false)
  expect(present(xPost({}, {})).locked).toBe(false)
})
it('notes a source found gone', () => {
  const a = xPost({}, {})
  expect(sourceStateNotice(a)).toBe('')
  expect(sourceStateNotice({ ...a, source_state: 'deleted' })).toBe(
    '原帖已删除',
  )
  expect(sourceStateNotice({ ...a, source_state: 'suspended' })).toBe(
    '作者已被封禁',
  )
  expect(sourceStateNotice({ ...a, source_state: 'author_deleted' })).toBe(
    '作者账号已不存在',
  )
  // Since the first capture that saw it, read from a fixed day.
  const now = new Date(2026, 10, 24, 12)
  const since = new Date(2026, 10, 5, 9).toISOString()
  expect(
    sourceStateNotice(
      {
        ...a,
        source_state: 'deleted',
        source_state_at: since,
      },
      now,
    ),
  ).toBe('11-05 09:00起原帖已删除')
  expect(
    sourceStateNotice(
      { ...a, source_state: 'author_deleted', source_state_at: since },
      now,
    ),
  ).toBe('11-05 09:00起作者账号已不存在')
  const profile = collection({
    source_state: 'suspended',
    source_state_at: since,
    graph: {
      root: 'p',
      relations: [],
      entities: [entity({ key: 'p', type: 'x.profile', data: {} })],
    },
  })
  expect(sourceStateNotice(profile, now)).toBe('11-05 09:00起账号被封禁')
  expect(sourceStateNotice({ ...profile, source_state: 'deleted' }, now)).toBe(
    '11-05 09:00起账号已不存在',
  )
})

it("shows an account's avatar from the platform until one is saved here", () => {
  const remote = asset({
    id: 'remote',
    purpose: 'avatar',
    state: 'failed',
    remote_url: 'https://pbs.twimg.com/profile_images/1/a.jpg',
  })
  const profile = (assets: Asset[]) =>
    collection({
      graph: {
        root: 'profile',
        relations: [],
        entities: [
          entity({ key: 'profile', type: 'x.profile', assets, data: {} }),
        ],
      },
    })
  const shown = present(profile([remote])).avatar!
  expect(shown.id).toBe('remote')
  expect(previewURL(shown)).toBe('https://pbs.twimg.com/profile_images/1/a.jpg')
  // A saved avatar always wins, wherever it sits.
  const saved = asset({ id: 'saved', purpose: 'avatar', url: '/media/saved' })
  expect(present(profile([remote, saved])).avatar?.id).toBe('saved')
  expect(previewURL(saved)).toBe('/media/saved')
  // Neither saved nor known to the platform: no avatar at all.
  const lost = asset({ id: 'lost', purpose: 'avatar', state: 'failed' })
  expect(present(profile([lost])).avatar).toBeUndefined()
})

it('keeps hashtags and mentions tight, the rest as it is', () => {
  expect(tightParts('看 #明日方舟 和 @someone，2026年11月')).toEqual([
    { text: '看 ' },
    { text: '#明日方舟', tight: true },
    { text: ' 和 ' },
    { text: '@someone', tight: true },
    { text: '，2026年11月' },
  ])
  expect(tightParts('')).toEqual([{ text: '' }])
})

it('says what a list of accounts left out, in words', () => {
  expect(ignoredText()).toBe('')
  expect(ignoredText([])).toBe('')
  expect(ignoredText(['media', 'author'])).toBe('已忽略：内容、作者')
  expect(ignoredText(['post_type', 'sensitive', 'reposted_by'])).toBe(
    '已忽略：动态类型、敏感内容、转发者',
  )
})

it('says which two conditions exclude each other', () => {
  expect(contradictionText()).toBe('')
  expect(
    contradictionText({ terms: ['platform:x', 'platform:instagram'] }),
  ).toBe('platform:x 和 platform:instagram 互斥，没有结果')
  expect(contradictionText({ terms: ['#猫', '-#猫'] })).toBe(
    '#猫 和 -#猫 互斥，没有结果',
  )
})

it('says of media left out for its size that it was not downloaded, and how large it is', () => {
  const kept = (patch: object) =>
    ({ state: 'removed', kind: 'video', ...patch }) as Asset
  const removed = kept({})
  expect(keptMark(removed)).toBe('已移除')
  expect(keptStatus(removed)).toBe('已移除')
  expect(restoreLabel(removed)).toBe('恢复下载')
  expect(removedLabel(removed)).toBe('视频已移除')

  const oversize = kept({ oversize: true, source_size: 3 * 1024 ** 3 })
  expect(keptMark(oversize)).toBe('未下载 · 3.0 GB')
  expect(keptStatus(oversize)).toBe('超过大小上限，未下载（3.0 GB）')
  expect(restoreLabel(oversize)).toBe('下载')
  expect(removedLabel(oversize)).toBe('视频超过大小上限，未下载')
  // A size the server never stated is left out.
  expect(keptMark(kept({ oversize: true }))).toBe('未下载')
  expect(keptStatus(kept({ oversize: true }))).toBe('超过大小上限，未下载')
  // Downloading by hand reads as any restore under way.
  expect(keptMark(kept({ oversize: true, restoring: true }))).toBe('下载中')
})

describe('unavailable media', () => {
  const gone = (reason?: string) =>
    asset({ id: 'gone', state: 'unavailable', unavailable_reason: reason })
  it('is counted, with the reasons in words where there is room', () => {
    expect(unavailableNote([asset({ id: 'kept', state: 'ready' })])).toBe('')
    expect(unavailableNote([gone('Deleted'), gone('Deleted')])).toBe(
      '有2个不可用的媒体',
    )
    expect(
      unavailableNote([gone('Deleted'), gone(''), gone('Dmcaed')], true),
    ).toBe('有3个不可用的媒体（已删除、版权投诉下架）')
    // A reason not known here is X's own word.
    expect(unavailableNote([gone('Other')], true)).toBe(
      '有1个不可用的媒体（Other）',
    )
  })
})
