import { onUnmounted, shallowRef, watch } from 'vue'
import { onShown } from './composables/useShown'
import {
  onEntryArrive,
  onEntryLeave,
  readEntryState,
  writeEntryState,
} from './entry-state'

/**
 * The media item the open viewer shows, while one is open. The page left
 * with it open keeps it in its state (entry-state, `viewer`), and coming
 * back to that page opens the viewer on it again.
 */
export const viewerShown = shallowRef<string>()
const VIEWER = 'viewer'

/** For MediaViewer: publish the item it shows while it is open. */
export function publishViewer(asset: () => string | undefined) {
  let mine: string | undefined
  watch(
    asset,
    (id) => {
      mine = id
      viewerShown.value = id
    },
    { immediate: true },
  )
  onUnmounted(() => {
    const closed = mine
    // The viewer's view link closes it as it navigates, and the router reads
    // this only a few microtasks later: it goes once the task is over.
    setTimeout(() => {
      if (viewerShown.value === closed) viewerShown.value = undefined
    }, 0)
  })
}

/**
 * The media item to open the viewer on again, on the page just come back
 * to (gone back or forward to, reloaded, its tab switched to); none after
 * any other navigation.
 */
export const viewerToReopen = shallowRef<string>()

/**
 * Keep the open viewer with each page of history. One viewer a page: kept
 * for the page, not by the component that opened it, so a page left with
 * none open forgets the one it had before. Call once (`trackTabs` does).
 */
export function keepViewer() {
  onEntryLeave(() => writeEntryState(VIEWER, viewerShown.value))
  onEntryArrive((arrival) => {
    viewerToReopen.value =
      arrival === 'return' ? readEntryState<string>(VIEWER) : undefined
  })
}

/**
 * For a component that opens the viewer over `assets`: when its page is
 * returned to with the viewer open on one of them, open it there. Only as
 * the component comes on screen, mounted or back from the page cache, or
 * as its media arrive meanwhile: a page left in the cache may hold the same
 * item.
 */
export function useViewerReopen(
  assets: () => readonly { id: string }[],
  open: (id: string) => void,
) {
  let shown = false
  function check() {
    const wanted = viewerToReopen.value
    if (!shown || !wanted || assets().every((asset) => asset.id !== wanted))
      return
    viewerToReopen.value = undefined
    open(wanted)
  }
  onShown(
    () => {
      shown = true
      check()
    },
    () => (shown = false),
  )
  // After the render, so the page is in the document for the dialog.
  watch(assets, check, { flush: 'post' })
}
