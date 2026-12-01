import { onUnmounted, shallowRef, watch } from 'vue'
import { onShown } from './composables/useShown'

/**
 * The media item the open viewer shows, while one is open. The page left
 * with it open keeps it in its tab's history entry (tab-state), and going
 * back to that entry opens the viewer on it again.
 */
export const viewerShown = shallowRef<string>()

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
 * The media item to open the viewer on again, on the page just gone back
 * or forward to; none after any other navigation.
 */
export const viewerToReopen = shallowRef<string>()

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
