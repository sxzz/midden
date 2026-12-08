import type { Router } from 'vue-router'

// After a deploy the page's lazily loaded parts (a page's component, the
// graph's worker) are gone from the server under their old hashed names: the
// next one it loads fails, and Vite says so with `vite:preloadError`. The
// page is then out of date as a whole, so it loads again, at the address it
// was going to; once only, so a part that is really missing does not reload
// it over and over.

const KEY = 'midden.stale-reload'
/** A second failure this soon after reloading for one is let through. */
export const RELOAD_GUARD = 60_000

/** Where the router is going: loading its page is what may fail. */
let target: string | undefined

/** Follows the router's navigations, for the address to reload at. */
export function trackNavigations(router: Router) {
  router.beforeEach((to) => {
    target = to.fullPath
  })
  router.afterEach(() => {
    target = undefined
  })
}

/**
 * Whether to reload for a failed chunk now: not when it already did within
 * RELOAD_GUARD. Remembers that it did.
 */
export function reloadAllowed(storage: Storage, now = Date.now()) {
  try {
    const last = Number(storage.getItem(KEY))
    if (last && now - last < RELOAD_GUARD) return false
    storage.setItem(KEY, String(now))
  } catch {
    // No storage (blocked): reloading could repeat, so it does not.
    return false
  }
  return true
}

/** Reloads the page when a lazily loaded part of an old build fails. */
export function watchStaleChunks() {
  addEventListener('vite:preloadError', (event) => {
    if (!reloadAllowed(sessionStorage)) return
    // The failure stays quiet; the page is about to load again.
    event.preventDefault()
    if (target) history.replaceState(history.state, '', target)
    location.reload()
  })
}
