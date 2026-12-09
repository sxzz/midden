import { expect, it, vi } from 'vitest'
import { linkChoices } from './link-choices'
import type { Collection } from './api'

vi.mock('./share', () => ({
  shareURL: (slug: string) => `https://midden.example.com/s/${slug}`,
  collectionHref: (id: string) => `/collection/${id}`,
}))

const ID = '11111111-1111-4111-8111-111111111111'
const collection = (type: string, extra: Partial<Collection> = {}, text = '') =>
  ({
    id: ID,
    url: 'https://x.com/example',
    author_name: '山野记录',
    text,
    assets: [],
    graph: {
      root: 'root',
      entities: [{ key: 'root', type, external_id: '1', data: {} }],
      relations: [],
    },
    ...extra,
  }) as unknown as Collection
const keys = (list: ReturnType<typeof linkChoices>) => list.map((c) => c.key)

it('offers the original and this site, a public link only with one', () => {
  const post = collection('x.post')
  expect(keys(linkChoices(post, { bot: false }))).toEqual(['origin', 'site'])
  const all = linkChoices(post, { bot: false, slug: 'own' })
  expect(all.map((c) => [c.label, c.url])).toEqual([
    ['X', 'https://x.com/example'],
    ['本站', new URL(`/collection/${ID}`, location.origin).href],
    ['公开链接', 'https://midden.example.com/s/own'],
  ])
})

it('names the original’s platform', () => {
  for (const [type, label] of [
    ['instagram.post', 'Instagram'],
    ['telegram.profile', 'Telegram'],
  ])
    expect(linkChoices(collection(type!), { bot: false })[0]!.label).toBe(label)
})

it('links this site to the Mini App inside Telegram', () => {
  const site = (bot: string | null | undefined) =>
    linkChoices(collection('x.post'), { bot })[1]!
  expect(site('ExampleBot').url).toBe(
    `https://t.me/ExampleBot?startapp=c_${ID}`,
  )
  expect(site(undefined)).toMatchObject({ url: undefined, reason: undefined })
  expect(site(null)).toMatchObject({ url: undefined, reason: 'Bot未运行' })
})

it('offers the Mini App’s link in a browser to someone with Telegram bound', () => {
  const post = collection('x.post')
  const choices = linkChoices(post, {
    bot: false,
    telegram: 'ExampleBot',
    slug: 'own',
  })
  expect(choices.map((c) => [c.key, c.name, c.url])).toEqual([
    ['origin', 'X链接', 'https://x.com/example'],
    ['site', '本站链接', new URL(`/collection/${ID}`, location.origin).href],
    ['telegram', 'Telegram链接', `https://t.me/ExampleBot?startapp=c_${ID}`],
    ['public', '公开链接', 'https://midden.example.com/s/own'],
  ])
  // In the Mini App this site's link is that one already.
  expect(
    keys(linkChoices(post, { bot: 'ExampleBot', telegram: 'ExampleBot' })),
  ).toEqual(['origin', 'site'])
})

it('keeps a gone original usable, saying why it no longer opens', () => {
  const origin = (
    type: string,
    source_state: 'deleted' | 'suspended' | 'author_deleted',
  ) => linkChoices(collection(type, { source_state }), { bot: false })[0]!
  expect(origin('x.post', 'deleted')).toMatchObject({
    url: collection('x.post').url,
    reason: '已删除',
  })
  expect(origin('x.post', 'suspended').url).toBe(collection('x.post').url)
  expect(origin('x.profile', 'deleted').reason).toBe('账号不存在')
  expect(origin('x.post', 'suspended').reason).toBe('已封禁')
  expect(origin('x.post', 'author_deleted').reason).toBe('账号不存在')
})

it('opens the original and the public link, not this site’s or Telegram’s', () => {
  const opens = (type: string) =>
    linkChoices(collection(type), {
      bot: false,
      telegram: 'ExampleBot',
      slug: 'own',
    }).map((c) => [c.key, c.open])
  expect(opens('x.post')).toEqual([
    ['origin', '打开X原帖'],
    ['site', undefined],
    ['telegram', undefined],
    ['public', '打开公开页面'],
  ])
  expect(opens('x.profile')[0]).toEqual(['origin', '打开X主页'])
  // A collection's own page links to its original on the card already.
  expect(
    linkChoices(collection('x.post'), {
      bot: false,
      slug: 'own',
      detail: true,
    }).map((c) => [c.key, c.open]),
  ).toEqual([
    ['origin', undefined],
    ['site', undefined],
    ['public', '打开公开页面'],
  ])
  // A gone original still opens, as it copies.
  const [gone] = linkChoices(
    collection('x.post', { source_state: 'deleted' }),
    { bot: false },
  )
  expect(gone).toMatchObject({
    open: '打开X原帖',
    url: collection('x.post').url,
  })
})
