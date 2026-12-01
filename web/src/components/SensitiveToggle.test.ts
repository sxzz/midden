import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, vaporInteropPlugin } from 'vue'
import { router } from '../router'
import { showSensitive } from '../sensitive'
import { mockApi } from '../testing/api'
import CollectionLibrary from './CollectionLibrary.vue'
const collection = {
  id: '00000000-0000-4000-8000-000000000001',
  text: '测试正文',
  author_name: '测试作者',
  url: 'https://example.test/post',
  assets: [
    {
      id: 'sensitive-image',
      url: '/v1/assets/sensitive-image?inline=1',
      state: 'ready',
      mime: 'image/png',
      sensitive: true,
    },
  ],
}
mockApi((path) => {
  if (path === '/collections' || path.startsWith('/collections?'))
    return { items: [collection] }
  if (path === '/tags' || path.startsWith('/shares')) return []
  if (path.endsWith('/annotation')) return { note: '', tags: [] }
  if (path.endsWith('/history')) return { items: [] }
  if (path.endsWith('/availability')) return { available: true }
  if (path.startsWith('/collections/')) return collection
  return {}
})
let unmount = () => {}
afterEach(() => {
  localStorage.clear()
  unmount()
  document.body.replaceChildren()
  location.hash = '/'
  vi.restoreAllMocks()
})
it('toggles sensitive media across the collection and detail without losing the preference', async () => {
  vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => {})
  location.hash = '/'
  const el = document.createElement('div')
  document.body.append(el)
  await router.push('/')
  const app = createApp(CollectionLibrary).use(vaporInteropPlugin).use(router)
  await router.isReady()
  app.mount(el)
  unmount = () => app.unmount()
  // Settings' switch.
  const toggle = () => (showSensitive.value = !showSensitive.value)
  const image = () =>
    el.querySelector('img[src="/v1/assets/sensitive-image?inline=1"]')
  await vi.waitFor(() => expect(el.textContent).toContain('测试正文'))
  const originalImage = image()!
  originalImage.dispatchEvent(new Event('load'))
  await nextTick()
  expect(originalImage.classList.contains('pending')).toBe(false)
  // Not in the page's header any more.
  expect(el.querySelector('[aria-label="显示敏感内容"]')).toBeNull()
  expect(image()).not.toBeNull()
  expect(image()?.closest('.blurred, .sensitive')).not.toBeNull()
  toggle()
  await nextTick()
  expect(image()).not.toBeNull()
  expect(image()?.closest('.blurred, .sensitive')).toBeNull()
  el.querySelector<HTMLAnchorElement>('.row .head')!.click()
  await vi.waitFor(() =>
    expect(el.querySelector('h1')?.textContent).toBe('帖子'),
  )
  await vi.waitFor(() => expect(image()).not.toBeNull())
  expect(image()?.closest('.blurred, .sensitive')).toBeNull()
  toggle()
  await nextTick()
  expect(image()).not.toBeNull()
  expect(image()?.closest('.blurred, .sensitive')).not.toBeNull()
  // Every resource here is sensitive, so the group asks once for all of them.
  expect(el.querySelector('.group-veil')?.getAttribute('aria-label')).toBe(
    '敏感内容，点按显示',
  )
  el.querySelector<HTMLButtonElement>('.group-veil')!.click()
  await nextTick()
  expect(image()).not.toBeNull()
  toggle()
  await nextTick()
  toggle()
  await nextTick()
  expect(image()).not.toBeNull()
  expect(image()?.closest('.blurred, .sensitive')).not.toBeNull()
  el.querySelector<HTMLAnchorElement>('.back-button')!.click()
  await vi.waitFor(() => expect(el.textContent).toContain('收藏库'))
  expect(showSensitive.value).toBe(false)
  expect(image()).not.toBeNull()
  expect(image()?.closest('.blurred, .sensitive')).not.toBeNull()
  expect(image()).toBe(originalImage)
  expect(image()?.classList.contains('pending')).toBe(false)
})
it('remembers the choice in this browser across reloads', async () => {
  vi.resetModules()
  localStorage.setItem('midden.showSensitive', '1')
  const reloaded = (await import('../sensitive')).showSensitive
  expect(reloaded.value).toBe(true)
  reloaded.value = false
  expect(localStorage.getItem('midden.showSensitive')).toBeNull()
  reloaded.value = true
  expect(localStorage.getItem('midden.showSensitive')).toBe('1')
})
