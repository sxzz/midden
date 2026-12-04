import { shallowRef, watch } from 'vue'
import { readCollection } from '../reads'
import { holdScroll } from '../scroll-restore'
import type { Collection } from '../api'

/**
 * Posts of a thread read lately, by collection id: moving along a thread
 * opens a post whose neighbours were just shown, which then show at once
 * (and in their place, so the page can open at the post) and are read
 * again behind them.
 */
const recent = new Map<string, Collection>()
const RECENT = 100

function remember(collection: Collection) {
  recent.delete(collection.id)
  recent.set(collection.id, collection)
  for (const id of recent.keys()) {
    if (recent.size <= RECENT) break
    recent.delete(id)
  }
}

/** For tests: forget what was read. */
export function forgetThreadPosts() {
  recent.clear()
}

/**
 * The saved collections of a thread's posts (`ids`), as they are read:
 * `ready` once each was read or failed, so the page knows where its own
 * post finally stands. A post that cannot be read stays out of `posts`;
 * its row shows what the thread's own post knows of it.
 */
export function useThreadPosts(ids: () => string[]) {
  const posts = shallowRef(new Map<string, Collection>())
  const ready = shallowRef(false)
  watch(
    () => ids().join(','),
    (joined, _, onCleanup) => {
      const list = joined ? joined.split(',') : []
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const known = new Map<string, Collection>()
      for (const id of list) {
        const cached = recent.get(id)
        if (cached) known.set(id, cached)
      }
      posts.value = known
      ready.value = known.size === list.length
      if (!list.length) return
      const read = Promise.allSettled(
        list.map(async (id) => {
          const collection = await readCollection(id, controller.signal)
          if (controller.signal.aborted) return
          remember(collection)
          posts.value = new Map(posts.value).set(id, collection)
        }),
      ).then(() => {
        if (!controller.signal.aborted) ready.value = true
      })
      // Posts not known yet change their rows' height as they come: the
      // page's scroll is kept where it goes until they have.
      if (!ready.value) holdScroll(read)
    },
    { immediate: true },
  )
  return { posts }
}
