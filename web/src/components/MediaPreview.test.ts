import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { asset } from '../testing/api'
import MediaPreview from './MediaPreview.vue'

let unmount = () => {}
afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('starts loading an image a screen and a half before it is in view', async () => {
  let options: IntersectionObserverInit | undefined
  let intersect = () => {}
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        callback: (entries: { isIntersecting: boolean }[]) => void,
        init: IntersectionObserverInit,
      ) {
        options = init
        intersect = () => callback([{ isIntersecting: true }])
      }
      observe() {}
      disconnect() {}
    },
  )
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(MediaPreview, {
    asset: () =>
      asset({
        id: 'one',
        mime: 'image/png',
        url: 'https://media.example.test/one.png',
      }),
    thumbnail: () => true,
  })
  app.mount(el)
  unmount = () => app.unmount()
  await nextTick()

  expect(options?.rootMargin).toBe('150% 0px')
  expect(el.querySelector('img')).toBeNull()
  intersect()
  await nextTick()
  expect(el.querySelector('img')).not.toBeNull()
})
