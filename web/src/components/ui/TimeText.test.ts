import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { NOW_TICK } from '../../composables/useNow'
import { zoneName } from '../../time'
import TimeText from './TimeText.vue'

const NOW = new Date(2026, 10, 29, 3, 29, 12)
const apps: { unmount: () => void }[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  for (const app of apps.splice(0)) app.unmount()
  document.body.replaceChildren()
  vi.useRealTimers()
})

function mount(props: Record<string, unknown>) {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(TimeText, props)
  app.mount(el)
  apps.push(app)
  return el
}

it('renders a <time> with its ISO value and the full time on hover', () => {
  const at = new Date(2026, 10, 28, 23, 10, 5)
  const time = mount({ at: at.toISOString() }).querySelector('time')!
  expect(time.textContent).toBe('昨天23:10')
  expect(time.getAttribute('datetime')).toBe(at.toISOString())
  expect(time.title).toBe(`2026年11月28日 23:10:05 ${zoneName(at)}`)
})

it('shows the long form, the clock alone, a bare day and seconds', () => {
  const at = new Date(2026, 10, 27, 20, 15, 3).toISOString()
  expect(mount({ at, form: 'long' }).textContent).toBe(
    '2026年11月27日 20:15:03',
  )
  expect(mount({ at, form: 'clock' }).textContent).toBe('20:15')
  expect(mount({ at, seconds: true }).textContent).toBe('11-27 20:15:03')
  const day = mount({ at: '2026-11-28', form: 'day' }).querySelector('time')!
  expect(day.textContent).toBe('昨天')
  expect(day.getAttribute('datetime')).toBe('2026-11-28')
  expect(day.title).toBe('2026年11月28日')
})

it('renders nothing for a missing time', () => {
  expect(mount({ at: null }).querySelector('time')).toBeNull()
})

it('moves a relative time on with the shared clock', async () => {
  const at = new Date(+NOW - 50_000).toISOString()
  const el = mount({ at })
  expect(el.textContent).toBe('50秒前')
  vi.advanceTimersByTime(NOW_TICK)
  await nextTick()
  expect(el.textContent).toBe('1分钟前')
  // Past ten minutes it turns into the clock.
  vi.advanceTimersByTime(40 * NOW_TICK)
  await nextTick()
  expect(el.textContent).toBe('今天03:28')
})

it('stops the clock while the page is hidden and reads it on return', async () => {
  const el = mount({ at: new Date(+NOW - 50_000).toISOString() })
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  visibility.mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(4 * NOW_TICK)
  await nextTick()
  expect(el.textContent).toBe('50秒前')
  visibility.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  await nextTick()
  expect(el.textContent).toBe('1分钟前')
  visibility.mockRestore()
})
