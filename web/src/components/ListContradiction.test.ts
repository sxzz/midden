import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, vaporInteropPlugin } from 'vue'
import { router } from '../router'
import { mockApi } from '../testing/api'
import CollectionLibrary from './CollectionLibrary.vue'

let contradiction: { terms: [string, string] } | undefined
beforeEach(() => {
  vi.spyOn(globalThis, 'scrollTo').mockImplementation(() => {})
  contradiction = { terms: ['is:repost', 'is:quote'] }
  mockApi((path) => {
    if (path.startsWith('/collections?'))
      return { items: [], ...(contradiction ? { contradiction } : {}) }
    if (path.startsWith('/collections/count'))
      return {
        count: 0,
        types: {},
        ...(contradiction ? { contradiction } : {}),
      }
    if (path === '/folders' || path === '/tags') return []
    return {}
  })
})
let unmount = () => {}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  location.hash = '/'
  vi.restoreAllMocks()
})

/** The line where the list's rows would be. */
const emptyLine = (el: HTMLElement) =>
  [...el.querySelectorAll('p.empty')]
    .map((p) => p.textContent?.trim())
    .find((text) => text !== '没有匹配项')

async function mount(query: string) {
  await router.push(`/?q=${encodeURIComponent(query)}`)
  const el = document.createElement('div')
  document.body.append(el)
  const app = createApp(CollectionLibrary).use(vaporInteropPlugin).use(router)
  await router.isReady()
  app.mount(el)
  unmount = () => app.unmount()
  return el
}

it('an empty list says which two of its conditions exclude each other', async () => {
  const el = await mount('is:repost is:quote')
  await vi.waitFor(() =>
    expect(emptyLine(el)).toBe('is:repost 和 is:quote 互斥，没有结果'),
  )
})

it('without one, the empty list says what it always did', async () => {
  contradiction = undefined
  const el = await mount('nothing')
  await vi.waitFor(() => expect(emptyLine(el)).toBe('没有匹配的收藏'))
})
