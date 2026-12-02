import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { filterMode } from '../filter-mode'
import { mockApi } from '../testing/api'
import CollectionFilters from './CollectionFilters.vue'

const TAGS = [
  { id: '00000000-0000-7000-8000-000000000001', name: '猫' },
  { id: '00000000-0000-7000-8000-000000000002', name: '狗' },
]
let unmount = () => {}
beforeEach(() => {
  localStorage.clear()
  filterMode.value = 'basic'
  mockApi((path) => (path === '/tags' ? TAGS : { items: [] }))
})
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  filterMode.value = 'basic'
  vi.unstubAllGlobals()
})

async function mount(query: string, props: { conflict?: string } = {}) {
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
const box = (el: HTMLElement) =>
  el.querySelector<HTMLInputElement>('input[aria-label="搜索或筛选"]')
const words = (el: HTMLElement) =>
  el.querySelector<HTMLInputElement>('input[aria-label="搜索"]')
async function type(input: HTMLInputElement, text: string) {
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
const enter = (input: HTMLInputElement) =>
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  )
const chips = (el: HTMLElement) =>
  [...el.querySelectorAll('.condition-chips li')].map((li) =>
    li.textContent?.trim(),
  )
const modeRadio = (el: HTMLElement, label: string) =>
  [
    ...el.querySelectorAll<HTMLInputElement>(
      '[aria-label="筛选模式"] input[type=radio]',
    ),
  ].find((input) => input.parentElement?.textContent?.trim() === label)!

it('basic: the controls without the query box, a chip per condition', async () => {
  const { el, search } = await mount(
    `tag=${TAGS[0]!.id}&not_tag=${TAGS[1]!.id}&media_type=image&visibility=private&saved_within=7d`,
  )
  expect(box(el)).toBeNull()
  // A box for words instead.
  expect(words(el)).not.toBeNull()
  // The same controls as advanced.
  expect(el.querySelector('[role=group][aria-label="平台"]')).not.toBeNull()
  expect(el.querySelector('.filter-summary')).toBeNull()
  await vi.waitFor(() =>
    expect(chips(el)).toEqual([
      '「猫」',
      '非「狗」',
      '图片',
      '私密',
      '最近7天',
    ]),
  )
  // Each × lifts its own condition and leaves the rest.
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="移除条件：非「狗」"]',
  )!.click()
  await nextTick()
  const last = new URLSearchParams(search.mock.lastCall![0] as string)
  expect(last.get('not_tag')).toBeNull()
  expect(last.get('tag')).toBe(TAGS[0]!.id)
  expect(last.get('media_type')).toBe('image')
  expect(chips(el)).toEqual(['「猫」', '图片', '私密', '最近7天'])
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="移除条件：最近7天"]',
  )!.click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith(
    `tag=${TAGS[0]!.id}&media_type=image&visibility=private`,
  )
})

it('basic: a chip per platform and post type chosen, an exclusion as the others', async () => {
  const { el, search } = await mount(
    new URLSearchParams({
      entity_type: 'instagram.post,telegram.post',
      q: '-is:original',
    }).toString(),
  )
  // Not original is quotes and reposts: no query box needed to say it.
  expect(box(el)).toBeNull()
  expect(chips(el)).toEqual(['Instagram', 'Telegram', '引用', '转发'])
  // Each × lifts its value; the others stay wanted.
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="移除条件：引用"]',
  )!.click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith(
    `post_type=repost&entity_type=${encodeURIComponent('instagram.post,telegram.post')}`,
  )
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="移除条件：Telegram"]',
  )!.click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith(
    'post_type=repost&entity_type=instagram.post',
  )
  expect(chips(el)).toEqual(['Instagram', '转发'])
  // The last one lifted is no filter.
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="移除条件：Instagram"]',
  )!.click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith('post_type=repost')
})

it('advanced: the query box and the summary, remembered on the device', async () => {
  const { el } = await mount('media_type=image')
  modeRadio(el, '高级').click()
  await nextTick()
  expect(box(el)).not.toBeNull()
  expect(box(el)!.value).toBe('has:image')
  expect(el.querySelector('.filter-summary')?.textContent).toBe('图片')
  expect(el.querySelector('.condition-chips')).toBeNull()
  expect(localStorage.getItem('midden.filterMode')).toBe('advanced')
  unmount()

  // The next list opens as the last one was left.
  const next = await mount('')
  expect(box(next.el)).not.toBeNull()
  modeRadio(next.el, '基本').click()
  await nextTick()
  expect(box(next.el)).toBeNull()
  expect(localStorage.getItem('midden.filterMode')).toBeNull()
})

it('an address with more than words opens advanced, whatever was chosen', async () => {
  const { el } = await mount(`q=${encodeURIComponent('cat OR dog')}`)
  expect(box(el)?.value).toBe('cat OR dog')
  expect(modeRadio(el, '高级').checked).toBe(true)
  // Not a choice: the device keeps its own.
  expect(filterMode.value).toBe('basic')
  // Nor can it go basic, whose box has words only; the switch says why.
  modeRadio(el, '基本').click()
  await nextTick()
  expect(box(el)).not.toBeNull()
  expect(modeRadio(el, '高级').checked).toBe(true)
  expect(el.textContent).toContain('查询用到了语法，基本模式只能搜索文字。')
  unmount()
  // Words alone are the basic box's.
  const plain = await mount('q=cat')
  expect(box(plain.el)).toBeNull()
  expect(words(plain.el)!.value).toBe('cat')
  expect(chips(plain.el)).toEqual(['搜索：cat'])
  unmount()
  // Exclusions the basic controls write ride in `q` too, and are no query.
  const excluded = await mount('q=-has%3Avideo')
  expect(box(excluded.el)).toBeNull()
  expect(chips(excluded.el)).toEqual(['非视频'])
})

it('basic searches words as they are, syntax too, and offers advanced', async () => {
  const { el, search } = await mount('')
  const input = words(el)!
  const hint = () => el.querySelector('.word-search p')
  await type(input, 'cat')
  expect(hint()).toBeNull()
  await type(input, 'is:repost cat')
  expect(hint()?.textContent).toContain('按文字搜索，不解析查询语法。')
  enter(input)
  await nextTick()
  // A word, not a term: no post type is chosen.
  expect(search).toHaveBeenLastCalledWith(
    new URLSearchParams({ q: '"is:repost" cat' }).toString(),
  )
  expect(chips(el)).toEqual(['搜索：is:repost cat'])
  expect(input.value).toBe('is:repost cat')
  // Into advanced the words go as the query that finds them.
  modeRadio(el, '高级').click()
  await nextTick()
  expect(box(el)!.value).toBe('"is:repost" cat')
  // And back, being words still.
  modeRadio(el, '基本').click()
  await nextTick()
  expect(words(el)!.value).toBe('is:repost cat')

  // Typed and not searched, it goes into the query box as typed, to be a
  // term there; the hint's button is the switch.
  await type(words(el)!, 'from:@alice')
  hint()!.querySelector('button')!.click()
  await nextTick()
  expect(box(el)!.value).toBe('from:@alice')
  // The × lifts the words.
  modeRadio(el, '基本').click()
  await nextTick()
  el.querySelector<HTMLButtonElement>(
    'button[aria-label="移除条件：搜索：is:repost cat"]',
  )!.click()
  await nextTick()
  expect(search).toHaveBeenLastCalledWith('')
})

it('says conditions exclude each other by the chips, or by the box', async () => {
  const conflict = 'is:quote 和 is:repost 互斥，没有结果'
  const basic = await mount('post_type=quote', { conflict })
  expect(basic.el.querySelector('.condition-chips + p')?.textContent).toBe(
    conflict,
  )
  unmount()
  const advanced = await mount('q=is%3Aquote%20is%3Arepost', { conflict })
  const note = [...advanced.el.querySelectorAll('[role=status]')].find(
    (p) => p.textContent?.trim() === conflict,
  )!
  expect(note.previousElementSibling?.matches('.query')).toBe(true)
})
