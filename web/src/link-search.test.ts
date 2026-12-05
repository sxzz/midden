import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, defineVaporComponent, nextTick, shallowRef } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import QueryBox from './components/QueryBox.vue'
import WordSearchBox from './components/WordSearchBox.vue'
import { isLink } from './link-search'
import { shareSlug } from './share'
import { mockApi } from './testing/api'

const SAVED = '0f6b2c1e-8a3d-4b5e-9c7f-1a2b3c4d5e6f'
const POST = 'https://fxtwitter.com/orla_fixture/status/1860000000000000001'
const OTHER = 'https://x.com/orla_fixture/status/1860000000000000002'

let unmount = () => {}
let api: ReturnType<typeof mockApi>
beforeEach(() => {
  // The server's lookup: only POST is saved.
  api = mockApi((path) => {
    const url = new URL(path, 'http://localhost')
    if (url.pathname === '/collections/by-link')
      return { id: url.searchParams.get('q') === POST ? SAVED : null }
    return { items: [] }
  })
})
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  shareSlug.value = ''
  vi.unstubAllGlobals()
})

const Empty = defineVaporComponent(() => [])

/** A search box at the library's list, and what it searched. */
async function mount(box: typeof QueryBox | typeof WordSearchBox) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'collections', component: Empty },
      { path: '/collection/:id', name: 'collection', component: Empty },
    ],
  })
  await router.push('/')
  const searched: string[] = []
  const el = document.createElement('div')
  document.body.append(el)
  const text = shallowRef('')
  const app = createVaporApp(box, {
    modelValue: () => text.value,
    'onUpdate:modelValue': () => (value: string) => (text.value = value),
    onSubmit: () => (query: string) => searched.push(query),
  }).use(router)
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  await router.isReady()
  const field = el.querySelector('input')!
  /** Type or paste `value` into the field, as the browser does. */
  const write = async (value: string, inputType = 'insertText') => {
    field.value = value
    field.dispatchEvent(new InputEvent('input', { inputType, bubbles: true }))
    await nextTick()
  }
  const enter = () =>
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
  const lookups = () =>
    api.mock.calls.filter(([path]) => path.startsWith('/collections/by-link'))
  return { router, searched, write, enter, lookups }
}

it('reads one link, and nothing else, as a link', () => {
  expect(isLink(POST)).toBe(true)
  expect(isLink(`  ${POST}\n`)).toBe(true)
  for (const text of ['orla_fixture', `${POST} cats`, 'x.com/a/status/1', ''])
    expect(isLink(text)).toBe(false)
})

for (const [name, box] of [
  ['basic', WordSearchBox],
  ['query', QueryBox],
] as const)
  it(`the ${name} box opens a saved link’s page on Enter or paste, and searches any other`, async () => {
    const { router, searched, write, enter, lookups } = await mount(box)

    // Words: searched at once, nothing looked up.
    await write('cats')
    enter()
    expect(searched).toEqual(['cats'])
    expect(lookups()).toHaveLength(0)

    // A saved link: its page, pushed over the list; no search.
    await write(POST)
    enter()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.fullPath).toBe(`/collection/${SAVED}`),
    )
    expect(searched).toEqual(['cats'])
    expect(lookups()[0]![0]).toBe(
      `/collections/by-link?q=${encodeURIComponent(POST)}`,
    )
    router.back()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.name).toBe('collections'),
    )

    // One not saved: searched as words, as before.
    await write(OTHER)
    enter()
    await vi.waitFor(() => expect(searched).toEqual(['cats', OTHER]))
    expect(router.currentRoute.value.name).toBe('collections')

    // Pasted: a saved link opens at once; one not saved waits for Enter.
    const before = lookups().length
    await write(OTHER, 'insertFromPaste')
    await vi.waitFor(() => expect(lookups()).toHaveLength(before + 1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(router.currentRoute.value.name).toBe('collections')
    await write(POST, 'insertFromPaste')
    await vi.waitFor(() =>
      expect(router.currentRoute.value.fullPath).toBe(`/collection/${SAVED}`),
    )
    expect(searched).toEqual(['cats', OTHER])
    // Typed, a link opens only on Enter.
    router.back()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.name).toBe('collections'),
    )
    const asked = lookups().length
    await write(POST)
    expect(lookups()).toHaveLength(asked)
  })

it('behind a share a link is words, never looked up', async () => {
  shareSlug.value = 'my-cats'
  const { router, searched, write, enter, lookups } = await mount(WordSearchBox)
  await write(POST, 'insertFromPaste')
  enter()
  expect(searched).toEqual([POST])
  expect(lookups()).toHaveLength(0)
  expect(router.currentRoute.value.name).toBe('collections')
})
