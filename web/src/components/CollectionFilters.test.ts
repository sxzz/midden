import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { filterMode } from '../filter-mode'
import { shareSlug } from '../share'
import { mockApi } from '../testing/api'
import CollectionFilters from './CollectionFilters.vue'

let unmount = () => {}
// Written for the advanced mode's query box and summary (filter-mode.ts).
beforeEach(() => {
  filterMode.value = 'advanced'
})
afterEach(() => {
  filterMode.value = 'basic'
})
beforeEach(() => {
  mockApi((path) => (path === '/tags' ? [] : { items: [] }))
})
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  shareSlug.value = ''
  vi.unstubAllGlobals()
})

async function mount(query: string, props: { folder?: boolean } = {}) {
  const search = vi.fn()
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(CollectionFilters, {
    query,
    onSearch: () => search,
    ...props,
  })
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  await nextTick()
  return { el, search }
}
const select = (el: HTMLElement, label: string) =>
  el.querySelector<HTMLSelectElement>(
    `select[aria-label="${CSS.escape(label)}"]`,
  )!
const options = (el: HTMLElement, label: string) =>
  [...select(el, label).options].map((option) => option.textContent?.trim())
async function choose(el: HTMLElement, label: string, value: string) {
  const picker = select(el, label)
  picker.value = value
  picker.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
}
/** The sort direction's toggle, named by what it sets and shows. */
const orderToggle = (el: HTMLElement) =>
  el.querySelector<HTMLButtonElement>('button[aria-label^="排序方向："]')
async function flipOrder(el: HTMLElement) {
  orderToggle(el)!.click()
  await nextTick()
}
/** A segmented control's choices, and picking one. */
const segments = (el: HTMLElement, label: string) =>
  [
    ...el.querySelectorAll(
      `[role="radiogroup"][aria-label="${CSS.escape(label)}"] label`,
    ),
  ].map((segment) => segment.textContent?.trim())
const segment = (el: HTMLElement, label: string, value: string) =>
  el.querySelector<HTMLInputElement>(
    `[role="radiogroup"][aria-label="${CSS.escape(label)}"] input[value="${CSS.escape(value)}"]`,
  )!
async function pick(el: HTMLElement, label: string, value: string) {
  segment(el, label, value).click()
  await nextTick()
}
/** A chip of a group of filter chips, by its name. */
const chipOf = (el: HTMLElement, group: string, name: string) =>
  [
    ...el.querySelectorAll<HTMLButtonElement>(
      `[aria-label="${CSS.escape(group)}"] button`,
    ),
  ].find(
    (button) =>
      button.textContent?.trim() === name ||
      button.getAttribute('aria-label')?.startsWith(`${name}：`),
  )!
/** Which chips of an exhaustive group are pressed, `全部` among them. */
const pressed = (el: HTMLElement, group: string) =>
  [
    ...el.querySelectorAll<HTMLButtonElement>(
      `[aria-label="${CSS.escape(group)}"] button[aria-pressed="true"]`,
    ),
  ].map((button) => button.textContent?.trim())
const ACCOUNTS =
  'entity_type=x.profile%2Cinstagram.profile%2Cthreads.profile%2Ctelegram.profile'
/** Type a query into the owner's box and press Enter. */
async function searchFor(el: HTMLElement, q: string) {
  const input = el.querySelector<HTMLInputElement>(
    'input[aria-label="搜索或筛选"]',
  )!
  input.value = q
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  )
  await nextTick()
}

it('orders a search by relevance, and by the chosen order within it', async () => {
  const { el, search } = await mount('')
  expect(options(el, '排序')).not.toContain('相关度')
  expect(select(el, '排序').value).toBe('published')

  await searchFor(el, 'cat')
  expect(search).toHaveBeenLastCalledWith('q=cat')
  expect(options(el, '排序')[0]).toBe('相关度')
  expect(select(el, '排序').value).toBe('relevance')
  // Relevance has no direction to pick.
  expect(orderToggle(el)).toBeNull()

  await choose(el, '排序', 'published')
  expect(search).toHaveBeenLastCalledWith('q=cat&sort=published')
  expect(orderToggle(el)!.textContent?.trim()).toBe('从新到旧')
  expect(orderToggle(el)!.getAttribute('aria-label')).toBe('排序方向：从新到旧')
  await choose(el, '排序', 'relevance')
  expect(search).toHaveBeenLastCalledWith('q=cat')

  // Ending the search ends relevance: the list's own default returns.
  await searchFor(el, '')
  expect(search).toHaveBeenLastCalledWith('')
  expect(options(el, '排序')).not.toContain('相关度')
  expect(select(el, '排序').value).toBe('published')
  unmount()

  // An order chosen before a search is kept by it.
  const chosen = await mount('sort=updated')
  await searchFor(chosen.el, 'cat')
  expect(chosen.search).toHaveBeenLastCalledWith('q=cat&sort=updated')
  expect(select(chosen.el, '排序').value).toBe('updated')
})

it('offers the count orders on the accounts tab only', async () => {
  const posts = await mount('')
  expect(options(posts.el, '排序')).toEqual([
    '发布时间',
    '添加时间',
    '更新时间',
    '存储空间',
  ])
  unmount()

  const { el, search } = await mount(ACCOUNTS)
  expect(options(el, '排序')).toEqual([
    '添加时间',
    '更新时间',
    '存储空间',
    '粉丝数',
    '关注数',
  ])
  await choose(el, '排序', 'followers')
  expect(search).toHaveBeenLastCalledWith(`sort=followers&${ACCOUNTS}`)
  expect(orderToggle(el)!.textContent?.trim()).toBe('从多到少')
  // Two directions: one button turns it over, and back.
  await flipOrder(el)
  expect(search).toHaveBeenLastCalledWith(
    `sort=followers&order=asc&${ACCOUNTS}`,
  )
  expect(orderToggle(el)!.getAttribute('aria-label')).toBe('排序方向：从少到多')
  await choose(el, '排序', 'following')
  expect(search).toHaveBeenLastCalledWith(
    `sort=following&order=asc&${ACCOUNTS}`,
  )
  await choose(el, '排序', 'storage')
  expect(orderToggle(el)!.textContent?.trim()).toBe('从小到大')
  await choose(el, '排序', 'updated')
  expect(orderToggle(el)!.textContent?.trim()).toBe('从旧到新')
  await flipOrder(el)
  expect(search).toHaveBeenLastCalledWith(`sort=updated&${ACCOUNTS}`)
  expect(orderToggle(el)!.textContent?.trim()).toBe('从新到旧')
})

it("reads a folder's count order as the update time on its posts tab", async () => {
  const { el } = await mount('tab=post&sort=followers', { folder: true })
  expect(select(el, '排序').value).toBe('updated')
  unmount()
  const accounts = await mount('tab=profile&sort=followers', { folder: true })
  expect(select(accounts.el, '排序').value).toBe('followers')
})

it('offers the count orders behind a public link too', async () => {
  shareSlug.value = 'slug'
  const { el } = await mount(`sort=following&${ACCOUNTS}`)
  expect(options(el, '排序')).toEqual(['更新时间', '粉丝数', '关注数'])
  expect(select(el, '排序').value).toBe('following')
})

it('filters deleted posts and suspended accounts, behind a share too', async () => {
  const posts = await mount('')
  // Short under the heading, which says the rest; in full in the summary.
  expect(segments(posts.el, '原站状态')).toEqual([
    '全部',
    '已删除',
    '作者被封禁',
  ])
  await pick(posts.el, '原站状态', 'deleted')
  expect(posts.search).toHaveBeenLastCalledWith('source_state=deleted')
  expect(posts.el.querySelector('.filter-summary')?.textContent).toBe(
    '原站已删除的动态',
  )
  unmount()

  const accounts = await mount(ACCOUNTS)
  expect(segments(accounts.el, '原站状态')).toEqual([
    '全部',
    '被封禁',
    '已不存在',
  ])
  await pick(accounts.el, '原站状态', 'suspended')
  expect(accounts.search).toHaveBeenLastCalledWith(
    `source_state=suspended&${ACCOUNTS}`,
  )
  await pick(accounts.el, '原站状态', '')
  expect(accounts.search).toHaveBeenLastCalledWith(ACCOUNTS)
  unmount()

  // Public on the platform, so a visitor can ask for it.
  shareSlug.value = 's'
  const shared = await mount('source_state=deleted')
  expect(segment(shared.el, '原站状态', 'deleted').checked).toBe(true)
})

it('shows excluded media as excluded chips, and excluded post types as the others', async () => {
  const { el, search } = await mount('')
  const chip = (group: string, name: string) => chipOf(el, group, name)
  const box = () =>
    el.querySelector<HTMLInputElement>('input[aria-label="搜索或筛选"]')!
  const last = () => new URLSearchParams(search.mock.lastCall![0] as string)
  const summary = () => el.querySelector('.filter-summary')?.textContent

  expect(pressed(el, '动态类型')).toEqual(['全部'])
  await searchFor(el, '-has:video -is:original')
  // Not original is quotes and reposts, which the address's types say;
  // excluded media have no parameter and ride in `q`.
  expect(search).toHaveBeenLastCalledWith(
    new URLSearchParams({
      post_type: 'quote,repost',
      q: '-has:video',
    }).toString(),
  )
  expect(select(el, '排序').value).toBe('published')
  expect(chip('内容', '视频').className).toContain('exclude')
  expect(chip('内容', '视频').getAttribute('aria-label')).toBe('视频：排除')
  expect(pressed(el, '动态类型')).toEqual(['引用', '转发'])
  expect(summary()).toBe('非视频 · 引用、转发')
  expect(box().value).toBe('-has:video (is:quote OR is:repost)')

  // Excluded, then neither.
  chip('内容', '视频').click()
  await nextTick()
  expect(last().get('q')).toBeNull()
  expect(chip('内容', '视频').className).not.toContain('exclude')
  // A tap wants a type or lets it go; there is no excluded state.
  chip('动态类型', '引用').click()
  await nextTick()
  expect(last().get('post_type')).toBe('repost')
  expect(pressed(el, '动态类型')).toEqual(['转发'])
  expect(box().value).toBe('is:repost')
  chip('动态类型', '原创').click()
  await nextTick()
  expect(last().get('post_type')).toBe('post,repost')
  expect(box().value).toBe('(is:original OR is:repost)')
  expect(summary()).toBe('原创、转发')
  // All of them is no filter.
  chip('动态类型', '引用').click()
  await nextTick()
  expect(last().get('post_type')).toBeNull()
  expect(pressed(el, '动态类型')).toEqual(['全部'])
  expect(box().value).toBe('')
  chip('动态类型', '引用').click()
  await nextTick()
  chip('动态类型', '全部').click()
  await nextTick()
  expect(last().get('post_type')).toBeNull()
  // Text-only excluded is any media.
  chip('内容', '纯文字').click()
  chip('内容', '纯文字').click()
  await nextTick()
  expect(last().get('q')).toBe('has:media')
  unmount()

  // From the address (a reload, a link), the same.
  const linked = await mount(
    new URLSearchParams({ q: 'cat -has:image -is:original' }).toString(),
  )
  expect(chipOf(linked.el, '内容', '图片').className).toContain('exclude')
  expect(pressed(linked.el, '动态类型')).toEqual(['引用', '转发'])
  expect(
    linked.el.querySelector<HTMLInputElement>('input[aria-label="搜索或筛选"]')!
      .value,
  ).toBe('cat -has:image (is:quote OR is:repost)')
  unmount()

  // Excluding the one type wanted leaves none, which no chip says: the
  // query keeps saying it, as it does what no other control can.
  const none = await mount(
    new URLSearchParams({ post_type: 'quote', q: '-is:quote' }).toString(),
  )
  expect(pressed(none.el, '动态类型')).toEqual(['引用'])
  expect(none.el.querySelector('.filter-summary')?.textContent).toBe(
    '引用 · 自定义',
  )
})

it('offers articles and polls beside the media, wanted or excluded', async () => {
  const { el, search } = await mount('')
  const chip = (name: string) => chipOf(el, '内容', name)
  const box = () =>
    el.querySelector<HTMLInputElement>('input[aria-label="搜索或筛选"]')!
  expect(
    [...el.querySelectorAll('[aria-label="内容"] button')].map((b) =>
      b.textContent?.trim(),
    ),
  ).toEqual(['全部', '图片', '视频', '纯文字', '文章', '投票'])
  chip('文章').click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith('media_type=article')
  expect(box().value).toBe('has:article')
  chip('投票').click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith(
    `media_type=${encodeURIComponent('article,poll')}`,
  )
  expect(el.querySelector('.filter-summary')?.textContent).toBe('文章、投票')
  // A second tap excludes, said in `q`.
  chip('文章').click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith(`q=-has%3Aarticle&media_type=poll`)
  expect(box().value).toBe('has:poll -has:article')
})

it('filters by any of the platforms chosen, all of them none', async () => {
  const { el, search } = await mount('')
  const chip = (name: string) => chipOf(el, '平台', name)
  const box = () =>
    el.querySelector<HTMLInputElement>('input[aria-label="搜索或筛选"]')!
  expect(pressed(el, '平台')).toEqual(['全部'])
  chip('Instagram').click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith('entity_type=instagram.post')
  chip('Telegram').click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith(
    `entity_type=${encodeURIComponent('instagram.post,telegram.post')}`,
  )
  expect(pressed(el, '平台')).toEqual(['Instagram', 'Telegram'])
  expect(box().value).toBe('(platform:instagram OR platform:telegram)')
  expect(el.querySelector('.filter-summary')?.textContent).toBe(
    'Instagram、Telegram',
  )
  chip('Threads').click()
  await nextTick()
  chip('X').click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith('')
  expect(pressed(el, '平台')).toEqual(['全部'])

  // An excluded platform is the others.
  await searchFor(el, 'cat -platform:x')
  expect(search).toHaveBeenLastCalledWith(
    `q=cat&entity_type=${encodeURIComponent('instagram.post,threads.post,telegram.post')}`,
  )
  expect(pressed(el, '平台')).toEqual(['Instagram', 'Threads', 'Telegram'])
  expect(box().value).toBe(
    'cat (platform:instagram OR platform:threads OR platform:telegram)',
  )
  unmount()

  // An account tab's platforms are its accounts'.
  const accounts = await mount(ACCOUNTS)
  chipOf(accounts.el, '平台', 'X').click()
  await nextTick()
  expect(accounts.search).toHaveBeenLastCalledWith('entity_type=x.profile')
})

it('says a searched link is not saved, over its words’ results', async () => {
  const saved = 'https://x.com/orla_fixture/status/1860000000000000001'
  const other = 'https://x.com/orla_fixture/status/1860000000000000002'
  const api = mockApi((path) => {
    const url = new URL(path, 'http://localhost')
    if (url.pathname === '/collections/by-link')
      return { id: url.searchParams.get('q') === saved ? 'c1' : null }
    return path === '/tags' ? [] : { items: [] }
  })
  const note = '收藏库中没有这个链接的内容，以下是按文字搜索的结果'
  const said = (el: HTMLElement) =>
    [...el.querySelectorAll('[role="status"]')].some(
      (p) => p.textContent?.trim() === note,
    )
  for (const mode of ['basic', 'advanced'] as const) {
    filterMode.value = mode
    const missing = await mount(`q=${encodeURIComponent(other)}`)
    await vi.waitFor(() => expect(said(missing.el)).toBe(true))
    unmount()
  }
  // Saved (it was opened from the box), or words: nothing to say.
  for (const q of [saved, 'cats']) {
    const { el } = await mount(`q=${encodeURIComponent(q)}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(said(el)).toBe(false)
    unmount()
  }
  // Behind a share a link is words alone, never looked up.
  shareSlug.value = 'my-cats'
  api.mockClear()
  const { el } = await mount(`q=${encodeURIComponent(other)}`)
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(said(el)).toBe(false)
  expect(
    api.mock.calls.some(([path]) => path.startsWith('/collections/by-link')),
  ).toBe(false)
})
