import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp, defineVaporComponent, nextTick, shallowRef } from 'vue'
import { serverDown } from '../api'
import KeepAliveHost from '../testing/KeepAliveHost.vue'
import { useRetry } from './useRetry'

const failed = shallowRef(false)
const retry = vi.fn()
const Part = defineVaporComponent(() => {
  useRetry(() => failed.value, retry)
  return document.createElement('p')
})
const Other = defineVaporComponent(() => document.createElement('p'))
const shown = shallowRef<'part' | 'other'>('part')
let unmount = () => {}
function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(KeepAliveHost, {
    is: () => (shown.value === 'part' ? Part : Other),
    viewKey: () => shown.value,
  })
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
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
  serverDown.value = false
  vi.useRealTimers()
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

it('while the server is away, retries at growing intervals while looked at, and at once when it is back', async () => {
  vi.useFakeTimers()
  mount()
  failed.value = true
  serverDown.value = true
  await nextTick()
  const at = (ms: number) => vi.advanceTimersByTime(ms)
  at(4999)
  expect(retry).toHaveBeenCalledTimes(0)
  at(1)
  expect(retry).toHaveBeenCalledTimes(1)
  at(10_000)
  expect(retry).toHaveBeenCalledTimes(2)
  at(20_000)
  expect(retry).toHaveBeenCalledTimes(3)
  at(30_000)
  at(30_000)
  expect(retry).toHaveBeenCalledTimes(5)
  // Not looked at: nothing; looked at again: at once, then on as before.
  visibility('hidden')
  at(120_000)
  expect(retry).toHaveBeenCalledTimes(5)
  visibility('visible')
  expect(retry).toHaveBeenCalledTimes(6)
  at(30_000)
  expect(retry).toHaveBeenCalledTimes(7)
  // The server answers again: what failed reads at once, and no more after.
  serverDown.value = false
  await nextTick()
  expect(retry).toHaveBeenCalledTimes(8)
  failed.value = false
  at(120_000)
  expect(retry).toHaveBeenCalledTimes(8)
})
