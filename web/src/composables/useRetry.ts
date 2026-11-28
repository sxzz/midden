import { onMounted, onUnmounted } from 'vue'
import { onShown } from './useShown'

/**
 * Read again what failed to load, on its own, once each time there is a
 * reason it may work now: the page is shown again (gone back or forward to,
 * or opened again from the page cache, which so never keeps a failure), the
 * connection is back (`online`), or the app is looked at again
 * (`visibilitychange`). Only while the component is on screen and `failed`
 * says the last read failed (and none is running), so one event asks once
 * and a failure again waits for the next event: no loop.
 */
export function useRetry(failed: () => boolean, retry: () => void) {
  let shown = false
  let mounted = false
  const again = () => {
    if (shown && failed()) retry()
  }
  onShown(
    () => {
      shown = true
      // Its first showing reads for itself.
      if (mounted) again()
      mounted = true
    },
    () => (shown = false),
  )
  const visible = () => {
    if (document.visibilityState === 'visible') again()
  }
  onMounted(() => {
    addEventListener('online', again)
    document.addEventListener('visibilitychange', visible)
  })
  onUnmounted(() => {
    removeEventListener('online', again)
    document.removeEventListener('visibilitychange', visible)
  })
}
