import {
  getCurrentScope,
  onScopeDispose,
  shallowRef,
  type ShallowRef,
} from 'vue'

/** How often relative times (e.g. 3 minutes ago) advance while the page is visible. */
export const NOW_TICK = 15_000

// One clock for the whole app: every time on screen reads it, so a long list
// costs one timer, not one per row. It runs only while something reads it
// and the page is visible; coming back to the page reads the clock at once.
const now = shallowRef(new Date())
let users = 0
let timer: ReturnType<typeof setInterval> | undefined

const tick = () => {
  now.value = new Date()
}
function start() {
  if (timer !== undefined || document.visibilityState === 'hidden') return
  timer = setInterval(tick, NOW_TICK)
}
function stop() {
  clearInterval(timer)
  timer = undefined
}
function onVisibility() {
  if (document.visibilityState === 'hidden') return stop()
  tick()
  start()
}

/** The shared current time, moving every 15 s while the page is visible. */
export function useNow(): Readonly<ShallowRef<Date>> {
  if (getCurrentScope()) {
    if (users++ === 0) {
      start()
      document.addEventListener('visibilitychange', onVisibility)
    }
    // Only when the clock fell behind (a throttled or stopped timer): a list
    // mounting row by row must not re-render every time already on screen.
    if (Math.abs(Date.now() - +now.value) >= NOW_TICK) tick()
    onScopeDispose(() => {
      if (--users) return
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    })
  }
  return now
}
