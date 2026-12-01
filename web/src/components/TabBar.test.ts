import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import {
  activeTab,
  emptyStacks,
  resetTab,
  returnToRoot,
  switchTab,
  tabStacks,
  type Page,
} from '../tab-state'
import { isTabRoot, suppressTabBar, tabOf } from '../tabbar'
import TabBar from './TabBar.vue'

vi.mock('../tab-state', async (original) => ({
  ...(await original<typeof import('../tab-state')>()),
  switchTab: vi.fn(),
  resetTab: vi.fn(),
  returnToRoot: vi.fn(),
}))

const { router, route } = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn() },
  route: { name: 'collections' as string, fullPath: '/' },
}))
vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  const { resolve } = await import('../testing/router')
  const current = reactive(route)
  Object.assign(route, { current })
  return {
    useRouter: () => ({
      ...router,
      // A remembered address, as the router splits it.
      resolve: (to: string | object) => {
        if (typeof to !== 'string') return resolve(to as never)
        const [path, query = ''] = to.split('?', 2)
        return {
          href: to,
          path,
          query: Object.fromEntries(new URLSearchParams(query)),
          hash: '',
        }
      },
    }),
    useRoute: () => current,
  }
})
/** A page of a tab's history; its own root page when `root`. */
const page = (path: string, root = false): Page => ({
  id: path,
  path,
  ...(root ? { root: true as const } : {}),
})
/**
 * Show a page of its route's own tab, unless another tab opened it: the
 * last page of the tab's history, over those `under` it.
 */
function at(
  name: string,
  fullPath: string,
  tab = tabOf(name),
  under: Page[] = [],
) {
  activeTab.value = tab
  if (tab)
    tabStacks.value = {
      ...tabStacks.value,
      [tab]: [...under, page(fullPath, isTabRoot(name) && tabOf(name) === tab)],
    }
  return Object.assign(
    (route as unknown as { current: typeof route }).current,
    { name, fullPath },
  )
}
at('collections', '/')

let unmount = () => {}
beforeEach(() => {
  vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => {})
})
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  tabStacks.value = emptyStacks()
  at('collections', '/')
})

const ACCOUNTS = '/?entity_type=x.profile,instagram.profile'
const CENTRE = '/relations?of=x%2Fx.profile%2F1'
/** Each tab as it was left: Explore on a post, Settings on a sub-page. */
function leftOn() {
  tabStacks.value = {
    explore: [page(ACCOUNTS, true), page('/collection/1')],
    captures: [page('/captures', true), page('/captures/1')],
    relations: [page(CENTRE, true)],
    settings: [page('/settings', true), page('/settings/admin')],
  }
}
/** A media query list that matches only the queries given. */
const media = (...matching: string[]) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matching.includes(query),
    addEventListener() {},
    removeEventListener() {},
  }))
function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(TabBar)
  app.mount(el)
  unmount = () => app.unmount()
  return el
}
const tab = (el: HTMLElement, label: string) =>
  [...el.querySelectorAll('a')].find((a) => a.textContent?.includes(label))!
const current = (el: HTMLElement) =>
  [...el.querySelectorAll('a[aria-current="page"]')].map((a) =>
    a.textContent?.trim(),
  )
const click = (target: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

it('links each other tab to the page it was left on, as a real link', async () => {
  leftOn()
  at('relations', CENTRE)
  const el = mount()
  expect(tab(el, '探索').getAttribute('href')).toBe('/collection/1')
  expect(tab(el, '设置').getAttribute('href')).toBe('/settings/admin')
  expect(tab(el, '采集').getAttribute('href')).toBe('/captures/1')
  tabStacks.value = {
    ...tabStacks.value,
    settings: [page('/settings?a=1', true)],
  }
  await nextTick()
  expect(tab(el, '设置').getAttribute('href')).toBe('/settings?a=1')
  // The open tab, on its root page, leads to its plain root, as tapping it
  // does.
  expect(tab(el, '关系').getAttribute('href')).toBe('/relations')
  // From a page opened in it, to its root page as that was left.
  at('collection', '/collection/1', 'explore', [page(ACCOUNTS, true)])
  await nextTick()
  expect(tab(el, '探索').getAttribute('href')).toBe(ACCOUNTS)
  expect(tab(el, '关系').getAttribute('href')).toBe(CENTRE)
  expect(el.querySelector('nav')?.getAttribute('aria-label')).toBe('主导航')
})

it('lights the tab shown, which a page opened from it stays in', async () => {
  const el = mount()
  expect(current(el)).toEqual(['探索'])
  for (const [name, label] of [
    ['collection', '探索'],
    ['captures', '采集'],
    ['capture', '采集'],
    ['relations', '关系'],
    ['collection-graph', '关系'],
    ['compare', '关系'],
    ['settings', '设置'],
    ['captures-watches', '采集'],
  ]) {
    at(name!, `/${name}`)
    await nextTick()
    expect(current(el)).toEqual([label])
  }
  // A post opened from Captures' record belongs to Captures.
  at('collection', '/collection/1', 'captures')
  await nextTick()
  expect(current(el)).toEqual(['采集'])
})

it('scrolls to the top when the open tab is tapped on its root', () => {
  const el = mount()
  const event = click(tab(el, '探索').querySelector('span')!)
  expect(event.defaultPrevented).toBe(true)
  expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  expect(resetTab).not.toHaveBeenCalled()
  expect(returnToRoot).not.toHaveBeenCalled()
  expect(switchTab).not.toHaveBeenCalled()
})

it('returns the open tab to its root page, resets it there, and switches to another', async () => {
  leftOn()
  const el = mount()
  // On a page opened in the tab: back to its root page, as it was left.
  at('collection', '/collection/1', 'explore', [page(ACCOUNTS, true)])
  await nextTick()
  click(tab(el, '探索'))
  expect(window.scrollTo).not.toHaveBeenCalled()
  expect(resetTab).not.toHaveBeenCalled()
  expect(returnToRoot).toHaveBeenLastCalledWith(expect.anything(), 'explore')
  // Another tab's root shown in this one is such a page too.
  at('relations', CENTRE, 'explore', [page('/', true)])
  await nextTick()
  click(tab(el, '探索'))
  expect(returnToRoot).toHaveBeenCalledTimes(2)
  // On the root itself, but filtered: the filters go.
  at('collections', ACCOUNTS)
  await nextTick()
  const event = click(tab(el, '探索'))
  expect(event.defaultPrevented).toBe(true)
  expect(resetTab).toHaveBeenLastCalledWith(expect.anything(), 'explore')
  expect(resetTab).toHaveBeenCalledTimes(1)
  // The plain root, wherever it is in the tab's history: only to the top.
  at('collections', '/', 'explore', [page('/', true), page('/collection/1')])
  await nextTick()
  click(tab(el, '探索'))
  expect(resetTab).toHaveBeenCalledTimes(1)
  expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
  vi.mocked(window.scrollTo).mockClear()
  // Captures' other tab, with its dialog open, goes back to Capture Records.
  at('captures-watches', '/captures/watches?dialog=accounts')
  await nextTick()
  click(tab(el, '采集'))
  expect(resetTab).toHaveBeenLastCalledWith(expect.anything(), 'captures')
  expect(returnToRoot).toHaveBeenCalledTimes(2)
  expect(window.scrollTo).not.toHaveBeenCalled()
  // Another tab: switched to with its own history.
  click(tab(el, '设置'))
  expect(switchTab).toHaveBeenLastCalledWith(expect.anything(), 'settings')
})

it('leaves a modified click to the browser, for a new tab', () => {
  const el = mount()
  for (const init of [{ metaKey: true }, { ctrlKey: true }]) {
    const event = click(tab(el, '探索'), init)
    expect(event.defaultPrevented).toBe(false)
  }
  click(tab(el, '设置'), { metaKey: true })
  expect(switchTab).not.toHaveBeenCalled()
  expect(resetTab).not.toHaveBeenCalled()
  expect(window.scrollTo).not.toHaveBeenCalled()
})

it('hides while the page scrolls down and while a page holds it down', async () => {
  vi.spyOn(performance, 'now').mockReturnValue(10_000)
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    value: 5000,
  })
  const el = mount()
  const nav = el.querySelector('nav')!
  const scrollTo = async (y: number) => {
    Object.defineProperty(globalThis, 'scrollY', {
      configurable: true,
      value: y,
    })
    dispatchEvent(new Event('scroll'))
    await nextTick()
  }
  expect(document.body.dataset.tabBar).toBe('shown')
  await scrollTo(100)
  await scrollTo(300)
  expect(nav.classList.contains('hidden')).toBe(true)
  expect(document.body.dataset.tabBar).toBe('hidden')
  await scrollTo(250)
  expect(nav.classList.contains('hidden')).toBe(false)
  // The multi-select bar takes its place.
  suppressTabBar('test', true)
  await nextTick()
  expect(nav.classList.contains('hidden')).toBe(true)
  suppressTabBar('test', false)
  await nextTick()
  expect(nav.classList.contains('hidden')).toBe(false)
  unmount()
  unmount = () => {}
  expect(document.body.dataset.tabBar).toBeUndefined()
  Object.defineProperty(globalThis, 'scrollY', { configurable: true, value: 0 })
})

it('stays out of the keyboard’s way on a touch screen', async () => {
  media('(pointer: coarse)')
  const el = mount()
  const nav = el.querySelector('nav')!
  const field = document.createElement('textarea')
  const box = Object.assign(document.createElement('input'), {
    type: 'checkbox',
  })
  document.body.append(field, box)
  field.focus()
  await nextTick()
  expect(nav.classList.contains('hidden')).toBe(true)
  box.focus()
  await nextTick()
  expect(nav.classList.contains('hidden')).toBe(false)
  vi.unstubAllGlobals()
})
