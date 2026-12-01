import { afterEach, expect, it } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import EntryPageHost from '../../testing/EntryPageHost.vue'
import EntryPageView from '../../testing/EntryPageView.vue'

let unmount = () => {}
afterEach(() => {
  unmount()
  unmount = () => {}
  document.body.replaceChildren()
})

it('keeps each page its own view, which a hidden page does not update', async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['a', 'b'].map((name) => ({
      path: `/${name}`,
      component: EntryPageView,
      props: { name },
    })),
  })
  await router.push('/a')
  const log: string[] = []
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(EntryPageHost, {
    record: () => (line: string) => log.push(line),
  }).use(router)
  await router.isReady()
  app.mount(el)
  unmount = () => app.unmount()
  await nextTick()
  const first = el.querySelector('.view')
  expect(first?.textContent).toBe('a action')

  await router.push('/b')
  await nextTick()
  expect(el.querySelector('.view')?.textContent).toBe('b action')
  await router.push('/a')
  await nextTick()
  // The view kept in the page cache, not a new one: under the Vapor
  // RouterView only the route's own component is cached by the key.
  expect(el.querySelector('.view')).toBe(first)
  expect(log).toEqual([
    'setup a in entry /a',
    'shown a',
    'setup b in entry /b',
    'hidden a',
    'shown b',
    'hidden b',
    'shown a',
  ])
})
