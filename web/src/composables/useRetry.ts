import { onMounted, onUnmounted, shallowRef, watch } from 'vue'
import { serverDown } from '../api'
import { onShown } from './useShown'

/**
 * While the server is away (maintenance, e.g. a deploy restarting it), how long to
 * wait before each read again: sooner at first, then every 30 seconds.
 */
export const BACKOFF = [5000, 10_000, 20_000, 30_000]

/**
 * Read again what failed to load, on its own, once each time there is a
 * reason it may work now: the page is shown again (gone back or forward to,
 * or opened again from the page cache, which so never keeps a failure), the
 * connection is back (`online`), the app is looked at again
 * (`visibilitychange`), or the server answers again after it was away.
 * Only while the component is on screen and `failed` says the last read
 * failed (and none is running), so one event asks once and a failure again
 * waits for the next event: no loop. While the server is away
 * (`serverDown`), it also reads again at the intervals of `BACKOFF`, while
 * the app is looked at.
 */
export function useRetry(failed: () => boolean, retry: () => void) {
  const shown = shallowRef(false)
  let mounted = false
  const again = () => {
    if (shown.value && failed()) retry()
  }
  onShown(
    () => {
      shown.value = true
      // Its first showing reads for itself.
      if (mounted) again()
      mounted = true
    },
    () => (shown.value = false),
  )

  let timer: ReturnType<typeof setTimeout> | undefined
  let step = 0
  const waiting = () =>
    shown.value &&
    failed() &&
    serverDown.value &&
    document.visibilityState === 'visible'
  function arm() {
    clearTimeout(timer)
    timer = setTimeout(
      () => {
        timer = undefined
        if (!waiting()) return
        step++
        retry()
        // The failure may stay on screen while the read runs; the next one
        // comes all the same, until the server answers.
        arm()
      },
      BACKOFF[Math.min(step, BACKOFF.length - 1)],
    )
  }
  function stop() {
    clearTimeout(timer)
    timer = undefined
  }
  watch(
    () => shown.value && failed() && serverDown.value,
    (away) => {
      if (away && !timer) arm()
    },
  )
  // Back: whatever failed meanwhile reads at once, and waits less next time.
  watch(serverDown, (down) => {
    if (down) return
    step = 0
    stop()
    again()
  })

  const visible = () => {
    if (document.visibilityState !== 'visible') return stop()
    again()
    if (waiting()) arm()
  }
  onMounted(() => {
    addEventListener('online', again)
    document.addEventListener('visibilitychange', visible)
  })
  onUnmounted(() => {
    stop()
    removeEventListener('online', again)
    document.removeEventListener('visibilitychange', visible)
  })
}
