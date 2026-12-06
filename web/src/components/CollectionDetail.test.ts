import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp } from 'vue'
import { shareSlug } from '../share'
import { collection, mockApi, type Request } from '../testing/api'
import CollectionDetail from './CollectionDetail.vue'
import type { Collection, Entity, HistoryPoint, Watch } from '../api'
const push = vi.fn()
vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push, resolve }) }
})

let unmount = () => {}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (
    this: HTMLDialogElement,
  ) {
    this.open = true
  })
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false
  })
})
/** The history every collection answers with. */
let history: HistoryPoint[] = []
/** The profile's watches (scheduled updates). */
let watches: Watch[] = []
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  shareSlug.value = ''
  history = []
  watches = []
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const profile = collection({
  id: 'profile',
  url: 'https://x.com/i/user/1',
  graph: {
    root: 'profile',
    relations: [],
    entities: [
      {
        key: 'profile',
        type: 'x.profile',
        external_id: '1',
        data: { name: '合成账号', username: 'synthetic', metadata: {} },
      },
    ],
  },
})
const post = collection({
  id: 'profile',
  url: 'https://x.com/synthetic/status/2',
  text: '合成帖子',
  graph: {
    root: 'post',
    relations: [],
    entities: [{ key: 'post', type: 'x.post', external_id: '2', data: {} }],
  },
})

async function mount(shown: Collection = profile) {
  /** What the collection's update answers, changed once one starts. */
  let update: object = { older: false }
  const sent: { path: string; body?: unknown }[] = []
  mockApi((path, request: Request) => {
    if (request.method === 'POST')
      sent.push({
        path,
        ...(request.body ? { body: JSON.parse(request.body) } : {}),
      })
    if (
      path === '/collections/profile' ||
      path === '/public/s/collections/profile'
    )
      return shown
    if (path.endsWith('/availability')) return { available: true }
    if (path.endsWith('/profile/follows'))
      return { following: 2, followers: 3, mutual: 1 }
    if (path === '/collections/profile/update') return update
    if (path === '/updates/preview')
      return shown === post
        ? { posts: 1, profiles: 0, listable: 0 }
        : {
            posts: 0,
            profiles: 1,
            listable: 1,
            counts: { following: 320, followers: 21_000 },
            older: false,
          }
    if (path === '/updates') {
      update = { record: { id: 'record', done: false }, older: false }
      return { id: 'record' }
    }
    if (path.startsWith('/watches?')) return { items: watches }
    if (path.startsWith('/shares')) return []
    if (path.endsWith('/annotation')) return { tags: [], note: '' }
    if (path.startsWith('/tags')) return []
    if (path.includes('/history')) return { items: history }
    if (path.includes('/collections?')) return { items: [] }
    return {}
  })
  vi.stubGlobal('crypto', { randomUUID: () => 'key' })
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(CollectionDetail, { id: 'profile' })
  app.mount(el)
  unmount = () => app.unmount()
  await vi.waitFor(() =>
    expect(el.textContent).toContain(
      shown === profile ? '合成账号' : '合成帖子',
    ),
  )
  return { el, sent }
}

/** Each list group's rows, by the text that starts them. */
const groups = (el: HTMLElement) =>
  [...el.querySelectorAll('.section-body')].map((body) =>
    [...body.querySelectorAll(':scope > button, :scope > a, :scope > label')]
      .map((row) => row.textContent?.trim().replace(/›$/, '').trim())
      .filter(Boolean),
  )
const button = (root: Element, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text,
  )!

/** The card's corner, by each button's name. */
const corner = (el: HTMLElement) =>
  [...(el.querySelector('.card-actions')?.children ?? [])].map(
    (b) => b.getAttribute('aria-label') || b.textContent?.trim(),
  )

/** The profile's line under its name, linking to it on its platform. */
const accountLine = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLAnchorElement>('.post header a')].find((a) =>
    a.textContent?.includes('@synthetic'),
  )

it("puts update and overflow in a profile card's corner, its own line links to it on X; update opens the sheet", async () => {
  const { el, sent } = await mount()
  await vi.waitFor(() => expect(corner(el)).toEqual(['更新', '更多操作']))
  // The profile's line under its name opens it on X instead of the corner.
  const line = accountLine(el)!
  expect(line.textContent).toBe('@synthetic↗')
  expect(line.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
    'X',
  )
  expect(line.getAttribute('href')).toBe('https://x.com/synthetic')
  expect(line.getAttribute('target')).toBe('_blank')
  // The list keeps scheduled updates and the pages; public share and the
  // deletions are in the card's overflow menu.
  expect(groups(el)).toContainEqual(['定期更新'])
  const rows = groups(el).flat()
  for (const other of ['更新', '打开原文', '公开分享', '删除这条收藏'])
    expect(rows).not.toContain(other)
  expect(el.querySelector('[aria-label="打开原文"]')).toBeNull()
  const menu = [...el.querySelectorAll('button')].map((b) =>
    b.textContent?.trim(),
  )
  expect(menu).toContain('公开分享')
  expect(menu).toContain('删除这条收藏')
  expect(el.textContent).not.toContain('抓关系网')
  button(el.querySelector('.card-actions')!, '更新').click()
  const sheet = await vi.waitFor(() => {
    const open = el.querySelector<HTMLDialogElement>('dialog.sheet[open]')
    expect(open).not.toBeNull()
    return open!
  })
  await vi.waitFor(() => expect(sheet.textContent).toContain('抓关系网'))
  expect(sheet.textContent).toContain('更新 @synthetic')
  expect(sheet.textContent).toContain('抓取范围')
  expect(sheet.textContent).toContain(
    '关注320 · 粉丝2.1万（超过5000，将跳过粉丝名单）',
  )
  expect(sent).toEqual([
    {
      path: '/updates/preview',
      body: { target: { target: 'collection', id: 'profile' } },
    },
  ])
  button(sheet, '开始更新').click()
  // While it runs, the button is a link to its progress.
  await vi.waitFor(() =>
    expect(corner(el)).toEqual(['更新中，查看进度', '更多操作']),
  )
  expect(
    el.querySelector('.card-actions a.card-pill')?.getAttribute('href'),
  ).toMatch(/^\/captures\//)
  expect(sent.at(-1)).toEqual({
    path: '/updates',
    body: {
      target: { target: 'collection', id: 'profile' },
      options: {
        posts: 'latest',
        count: 100,
        capture_references: true,
        relations: false,
        max_file_mb: 0,
      },
    },
  })
})

it('a post opens the sheet with its references alone', async () => {
  const { el, sent } = await mount(post)
  const actions = () => el.querySelector<HTMLElement>('.card-actions')!
  await vi.waitFor(() => expect(button(actions(), '更新').disabled).toBe(false))
  button(actions(), '更新').click()
  const sheet = await vi.waitFor(() => {
    const open = el.querySelector<HTMLDialogElement>('dialog.sheet[open]')
    expect(open).not.toBeNull()
    return open!
  })
  await vi.waitFor(() =>
    expect(sheet.textContent).toContain('采集引用、转发的原帖'),
  )
  expect(sheet.textContent).not.toContain('抓动态')
  expect(sheet.textContent).not.toContain('抓关系网')
  button(sheet, '开始更新').click()
  await vi.waitFor(() => expect(corner(el)[0]).toBe('更新中，查看进度'))
  expect(sent.at(-1)).toMatchObject({
    path: '/updates',
    body: { options: { capture_references: true } },
  })
})

it('says when it was last captured among the card’s details, with no footnote', async () => {
  const { el } = await mount()
  await vi.waitFor(() => expect(groups(el)).toContainEqual(['定期更新']))
  expect(el.querySelector('.section-footnote')).toBeNull()
  expect(el.textContent).not.toContain('版本抓取于')
  const captured = [...el.querySelectorAll('.post .detail')].filter((detail) =>
    detail.textContent?.startsWith('最后抓取'),
  )
  expect(captured).toHaveLength(1)
  expect(captured[0]!.querySelector('time')?.getAttribute('datetime')).toBe(
    '2026-01-01T00:00:00.000Z',
  )
})

it('names the language among the card’s details just before its UUID, when known', async () => {
  const details = (el: HTMLElement) =>
    [...el.querySelectorAll('.post .detail')].map((detail) => [
      detail.querySelector('.label')?.textContent,
      detail.lastElementChild?.textContent,
    ])
  let { el } = await mount({ ...post, lang: 'zh-Hans' })
  await vi.waitFor(() =>
    expect(details(el)).toContainEqual(['UUID', 'profile']),
  )
  const uuid = details(el).findIndex(([label]) => label === 'UUID')
  expect(details(el)[uuid - 1]).toEqual(['语言', '简体中文'])
  unmount()
  ;({ el } = await mount())
  await vi.waitFor(() =>
    expect(details(el)).toContainEqual(['UUID', 'profile']),
  )
  expect(details(el).map(([label]) => label)).not.toContain('语言')
})

it('a watched profile says how often and when next; the row opens its sheet', async () => {
  // A fixed noon (only Date is faked), so 23:05 is today and never minutes away.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 24, 12))
  const next = new Date(2026, 10, 24, 23, 5)
  watches = [
    {
      id: 'w',
      target: 'collection',
      target_id: 'profile',
      handle: 'synthetic',
      url: 'https://x.com/i/user/1',
      every: { count: 6, unit: 'hour' },
      time_zone: 'UTC',
      options: {
        posts: 'latest',
        count: 100,
        capture_references: true,
        relations: false,
        max_file_mb: 0,
      },
      enabled: true,
      next_run_at: next.toISOString(),
      created_at: '2026-11-20T00:00:00Z',
    },
  ]
  const { el } = await mount()
  const update = el.querySelector<HTMLElement>('.update .section-body')!
  await vi.waitFor(() =>
    expect(update.textContent).toContain('定期更新下次23:05每6小时'),
  )
  ;[...update.querySelectorAll('button')]
    .find((b) => b.textContent?.startsWith('定期更新'))!
    .click()
  const sheet = await vi.waitFor(() => {
    const open = el.querySelector<HTMLDialogElement>('dialog.sheet[open]')
    expect(open?.textContent).toContain('定期更新 @synthetic')
    return open!
  })
  await vi.waitFor(() => expect(sheet.textContent).toContain('取消定期更新'))
  expect(
    sheet.querySelector<HTMLInputElement>('input[aria-label="间隔"]')?.value,
  ).toBe('6')
  expect(
    sheet.querySelector<HTMLSelectElement>('select[aria-label="单位"]')?.value,
  ).toBe('hour')
})

it('lists the posts quoting or reposting a post under it, headed by their counts', async () => {
  const { el } = await mount({
    ...post,
    incoming_relations: [
      {
        type: 'quoted',
        entity: {
          key: 'quoting',
          type: 'x.post',
          external_id: '3',
          saved_collection_id: 'quoting',
          data: { text: '引用它的动态' },
        },
      },
      {
        type: 'reposted',
        entity: {
          key: 'reposter',
          type: 'x.profile',
          external_id: '4',
          saved_collection_id: 'reposter',
          data: { username: 'reposter' },
        },
      },
    ],
  })
  const section = await vi.waitFor(() => {
    const found = el.querySelector('.section.quoted-by')
    expect(found).not.toBeNull()
    return found!
  })
  expect(section.querySelector('.section-title')?.textContent).toBe(
    '1条引用 · 1次转发',
  )
  expect(section.querySelectorAll('.relation')).toHaveLength(2)
  expect(section.textContent).toContain('引用它的动态')
  // Not on the card, and nothing explains them.
  expect(el.querySelector('article.post .relation')).toBeNull()
  expect(el.textContent).not.toContain('当前动态')
})

it('has no such section when nothing quotes or reposts it', async () => {
  const { el } = await mount(post)
  expect(el.querySelector('.quoted-by')).toBeNull()
})

it('a post has no scheduled updates', async () => {
  const { el } = await mount(post)
  await vi.waitFor(() => expect(corner(el)[0]).toBe('更新'))
  expect(el.textContent).not.toContain('定期更新')
})

/** A post by an account whose newest profile reads `current`. */
const authored = (current: Entity['data']): Collection => ({
  ...post,
  graph: {
    root: 'post',
    relations: [{ source: 'post', target: 'author', type: 'authored_by' }],
    entities: [
      ...post.graph!.entities,
      {
        key: 'author',
        type: 'x.profile',
        external_id: '1',
        data: { name: '旧名字', username: 'synthetic', metadata: {} },
        current: { id: 'v2', data: current },
      },
    ],
  },
})

it('switches the authors between their newest and captured profiles in the menu', async () => {
  const { el } = await mount(
    authored({ name: '新名字', username: 'synthetic', metadata: {} }),
  )
  const name = () => el.querySelector('.post .author .name')?.textContent
  expect(name()).toBe('新名字')
  // Not on the card: in its overflow menu, first.
  expect(el.querySelector('.post header')?.textContent).not.toContain('资料')
  const items = () =>
    [...el.querySelectorAll('.action')].map((b) => b.textContent?.trim())
  expect(items()[0]).toBe('显示抓取时资料')
  button(el, '显示抓取时资料').click()
  await vi.waitFor(() => expect(name()).toBe('旧名字'))
  expect(items()[0]).toBe('显示最新资料')
  button(el, '显示最新资料').click()
  await vi.waitFor(() => expect(name()).toBe('新名字'))
})

it('offers no profile switch when the newest profile looks the same', async () => {
  // Only the counts changed.
  const { el } = await mount(
    authored({
      name: '旧名字',
      username: 'synthetic',
      metadata: { followers: 2 },
    }),
  )
  await vi.waitFor(() => expect(corner(el)).toContain('更多操作'))
  expect(el.textContent).not.toContain('抓取时资料')
  expect(el.textContent).not.toContain('最新资料')
})

it("keeps a profile's update label on a phone; a post's is a round icon there", async () => {
  // jsdom has no container queries: what hides the label is its class.
  const label = (el: HTMLElement) =>
    el.querySelector('.card-actions .update .label')!
  let { el } = await mount()
  await vi.waitFor(() => expect(corner(el)[0]).toBe('更新'))
  expect(label(el).className).not.toContain('max-rail:hidden')
  unmount()
  ;({ el } = await mount(post))
  await vi.waitFor(() => expect(corner(el)[0]).toBe('更新'))
  expect(label(el).className).toContain('max-rail:hidden')
})

it('shows no update behind a public link, only the link to X and copy link on the card', async () => {
  shareSlug.value = 's'
  const { el } = await mount()
  expect(el.querySelector('.update')).toBeNull()
  expect(el.textContent).not.toContain('查看进度')
  expect(corner(el)).toEqual(['更多操作'])
  expect(accountLine(el)?.getAttribute('href')).toBe('https://x.com/synthetic')
  // When it was last captured stays, among the card's details.
  expect(el.querySelector('.section-footnote')).toBeNull()
  expect(el.querySelector('.post .details')?.textContent).toMatch(
    /最后抓取\d{4}年/,
  )
})

it('links each follow count to the library under the relations filter', async () => {
  const { el } = await mount()
  await vi.waitFor(() =>
    expect(el.querySelectorAll('.follows a')).toHaveLength(3),
  )
  const links = [...el.querySelectorAll<HTMLAnchorElement>('.follows a')]
  expect(links.map((a) => a.textContent)).toEqual(['2', '3', '1'])
  expect(
    links.map((a) => {
      const q = new URLSearchParams(a.getAttribute('href')!.split('?', 2)[1])
      return [q.get('entity_type'), q.get('rel_of'), q.get('rel')]
    }),
  ).toEqual(
    ['following', 'followers', 'mutual'].map((rel) => [
      'x.profile,instagram.profile,threads.profile,telegram.profile',
      'x/x.profile/1',
      rel,
    ]),
  )
  links[2]!.click()
  expect(push).toHaveBeenLastCalledWith({
    name: 'collections',
    query: {
      entity_type:
        'x.profile,instagram.profile,threads.profile,telegram.profile',
      rel_of: 'x/x.profile/1',
      rel: 'mutual',
    },
  })
})

it('keeps the follow counts plain behind a public link', async () => {
  shareSlug.value = 's'
  const { el } = await mount()
  await vi.waitFor(() =>
    expect(el.querySelector('.follows')?.textContent).toContain('互关'),
  )
  expect(el.querySelector('.follows a')).toBeNull()
  expect(
    [...el.querySelectorAll('.follows dd')].map((dd) => dd.textContent),
  ).toEqual(['2', '3', '1'])
})

it("moves a profile's timeline to the profile tab of its history; a post keeps its own", async () => {
  history = ['c2', 'c1'].map((id) => ({
    capture_id: id,
    revision_id: id,
    observed_at: '2026-03-02T03:00:00.000Z',
  }))
  const { el } = await mount()
  // Two versions are enough for the page, with no change listed yet.
  const link = await vi.waitFor(() => {
    const found = [...el.querySelectorAll('a')].find(
      (a) => a.textContent?.trim().replace(/›$/, '').trim() === '历史',
    )
    expect(found).toBeDefined()
    return found!
  })
  expect(link.getAttribute('href')).toBe('/collection/profile/history')
  expect(el.querySelector('input[type="range"]')).toBeNull()
  expect(el.textContent).not.toContain('资料变化')
  unmount()
  document.body.replaceChildren()
  const shown = await mount(post)
  await vi.waitFor(() =>
    expect(shown.el.querySelector('input[type="range"]')).not.toBeNull(),
  )
  expect(shown.el.textContent).toContain('内容变化')
  expect(shown.el.textContent).not.toContain('历史')
})

it.each([
  ['a post', post, 'true'],
  ['an account', profile, 'false'],
] as const)('starts the notes under %s accordingly', async (_, shown, open) => {
  const { el } = await mount(shown)
  const toggle = el.querySelector('.annotations-block > button')!
  expect(toggle.getAttribute('aria-expanded')).toBe(open)
})
