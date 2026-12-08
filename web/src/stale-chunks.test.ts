import { afterEach, expect, it, vi } from 'vitest'
import { RELOAD_GUARD, reloadAllowed, watchStaleChunks } from './stale-chunks'

afterEach(() => {
  sessionStorage.clear()
  vi.restoreAllMocks()
})

it('reloads for a failed chunk once, not again soon after', () => {
  expect(reloadAllowed(sessionStorage, 1000)).toBe(true)
  expect(reloadAllowed(sessionStorage, 1000 + RELOAD_GUARD - 1)).toBe(false)
  expect(reloadAllowed(sessionStorage, 1000 + RELOAD_GUARD)).toBe(true)
})

it('without storage it never reloads, which could repeat', () => {
  const blocked = {
    getItem: () => {
      throw new DOMException('denied', 'SecurityError')
    },
  } as unknown as Storage
  expect(reloadAllowed(blocked)).toBe(false)
})

it('a failed chunk reloads the page and keeps the failure quiet; a second lets it through', () => {
  const reload = vi.fn()
  vi.spyOn(globalThis, 'location', 'get').mockReturnValue({
    ...location,
    reload,
  })
  watchStaleChunks()
  const fail = () => {
    const event = new Event('vite:preloadError', { cancelable: true })
    dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(fail()).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(fail()).toBe(false)
  expect(reload).toHaveBeenCalledTimes(1)
})
