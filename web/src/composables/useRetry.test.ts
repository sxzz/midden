import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, KeepAlive, nextTick, shallowRef } from 'vue'
import { useRetry } from './useRetry'

const failed = shallowRef(false)
const retry = vi.fn()
const Part = {
  setup() {
    useRetry(() => failed.value, retry)
    return () => h('p')
  },
}
const Other = { render: () => h('p') }
const shown = shallowRef<'part' | 'other'>('part')
let unmount = () => {}
function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createApp({
    setup: () => () =>
      h(KeepAlive, null, [
        shown.value === 'part' ? h(Part, { key: 'part' }) : h(Other),
      ]),
  })
  app.mount(el)
  unmount = () => app.unmount()
}
const visibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}
afterEach(() => {
  unmount()
  failed.value = false
  shown.value = 'part'
  retry.mockReset()
  visibility('visible')
})

it('retries what failed once per reason: online, looked at again, shown again', async () => {
  mount()
  // Its first showing reads for itself.
  expect(retry).not.toHaveBeenCalled()
  failed.value = true
  dispatchEvent(new Event('online'))
  expect(retry).toHaveBeenCalledTimes(1)
  visibility('hidden')
  expect(retry).toHaveBeenCalledTimes(1)
  visibility('visible')
  expect(retry).toHaveBeenCalledTimes(2)
  // Hidden in the page cache: nothing until it is shown again.
  shown.value = 'other'
  await nextTick()
  dispatchEvent(new Event('online'))
  expect(retry).toHaveBeenCalledTimes(2)
  shown.value = 'part'
  await nextTick()
  expect(retry).toHaveBeenCalledTimes(3)
})

it('asks nothing while nothing failed', async () => {
  mount()
  dispatchEvent(new Event('online'))
  visibility('visible')
  shown.value = 'other'
  await nextTick()
  shown.value = 'part'
  await nextTick()
  expect(retry).not.toHaveBeenCalled()
})
