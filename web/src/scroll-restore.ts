import { settleBar } from './tabbar'

/** How long a page may take to grow tall enough for the position. */
const PATIENCE = 3000
const INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

let stop = () => {}
/** Content still loading above the place being kept (`holdScroll`). */
const holds = new Set<Promise<unknown>>()

/**
 * Scroll the window to `y`. A page whose content is still loading (a detail
 * shown again after the cache let it go, or after a reload) is too short at
 * first: keep scrolling there as it grows, until it gets there and nothing
 * above it is still loading (`holdScroll`), the reader scrolls, another
 * page is restored, or a few seconds pass. A function is asked again each
 * time, for a place that moves as what is above it loads
 * (`scrollToElement`).
 */
export function restoreScroll(to: number | (() => number)) {
  stop()
  const y = () => Math.max(0, Math.round(typeof to === 'number' ? to : to()))
  const reached = () => Math.abs(window.scrollY - y()) < 2
  const settled = () => reached() && !holds.size
  // Only a jump the page makes itself keeps the bottom bar where it is.
  const apply = () => {
    if (reached()) return
    settleBar(400)
    window.scrollTo(0, y())
  }
  apply()
  if (settled() || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => {
    apply()
    if (settled()) done()
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  function done() {
    observer.disconnect()
    clearTimeout(timer)
    for (const type of INPUT) removeEventListener(type, done)
    stop = () => {}
  }
  timer = setTimeout(done, PATIENCE)
  stop = done
  observer.observe(document.body)
  for (const type of INPUT) addEventListener(type, done, { passive: true })
}

/**
 * Bring `element` to the top of the window, below what its
 * `scroll-margin-top` keeps clear (a sticky bar), and keep it there while
 * what is above it loads, as `restoreScroll` does.
 */
export function scrollToElement(element: Element) {
  restoreScroll(
    () =>
      element.getBoundingClientRect().top +
      window.scrollY -
      // A computed length is in px (`68px`).
      (Number(getComputedStyle(element).scrollMarginTop.replace('px', '')) ||
        0),
  )
}

/**
 * Content is loading above where a page is being put back or brought to
 * (a thread's earlier posts): the scroll is kept there until it has
 * loaded, not only until it is first reached, so what loads does not push
 * the reader's place down. Within the same few seconds at most.
 */
export function holdScroll(loading: Promise<unknown>) {
  holds.add(loading)
  void loading.finally(() => holds.delete(loading))
}
