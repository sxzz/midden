<script setup vapor lang="ts">
import { onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { call, client, type Asset } from '../api'
import { toastFailure } from '../composables/useToast'
import { mediaRemovals } from '../media-removals'
import { isRemoved, restoreLabel } from '../presentation'
import { shareSlug } from '../share'
import { can } from '../user'
// The viewer's overflow menu for media not saved here (removed, or downloading after a
// restore), shown from the platform: restore and view on original site. What state it is
// in is a status label beside the counter (`MediaViewer`), not here.
const props = defineProps<{
  asset: Asset
  /** The collection it belongs to, which a restore names. */
  collection?: string
  /** The post on the platform. */
  source?: string
}>()
const open = shallowRef(false)
const more = useTemplateRef<HTMLButtonElement>('more')
// The menu item focused goes with the menu: focus stays in the viewer, where
// the arrow keys move between items.
function closeMenu() {
  open.value = false
  more.value?.focus({ preventScroll: true })
}
const restoring = shallowRef(false)
const canRestore = () =>
  !shareSlug.value &&
  can.delete &&
  !!props.collection &&
  isRemoved(props.asset) &&
  !restoring.value
/**
 * Restore / redownload: the original comes back as it was, linked back at once or
 * downloaded again. The pages behind load again (`mediaRemovals`), and the
 * viewer follows them.
 */
async function restore() {
  closeMenu()
  if (!props.collection) return
  restoring.value = true
  try {
    await call(
      client['media-removals'].restore.$post({
        json: { collection: props.collection, asset: props.asset.id },
      }),
    )
    mediaRemovals.value++
  } catch (error) {
    toastFailure(error)
  } finally {
    restoring.value = false
  }
}
// A press anywhere else puts the menu away.
function away(event: PointerEvent) {
  if (!(event.target as Element).closest('.removed-actions')) open.value = false
}
watch(open, (now) => {
  if (now) document.addEventListener('pointerdown', away, true)
  else document.removeEventListener('pointerdown', away, true)
})
watch(
  () => props.asset.id,
  () => {
    open.value = false
  },
)
onBeforeUnmount(() => document.removeEventListener('pointerdown', away, true))
function keydown(event: KeyboardEvent) {
  // Escape closes the menu, not the viewer.
  if (event.key !== 'Escape' || !open.value) return
  event.preventDefault()
  event.stopPropagation()
  closeMenu()
}
</script>

<template>
  <div
    class="removed-actions flex gap-0.5 items-center relative"
    @keydown="keydown"
  >
    <template v-if="canRestore() || source">
      <button
        ref="more"
        type="button"
        class="more viewer-button active:(bg-white/16 scale-90) aria-expanded:bg-white/16"
        aria-label="更多"
        title="更多"
        aria-haspopup="menu"
        :aria-expanded="open"
        @click="open = !open"
      >
        <span class="i-lucide-ellipsis size-5.25" aria-hidden="true" />
      </button>
      <div
        v-if="open"
        class="menu viewer-menu min-w-44 right--0.75 top-[calc(100%+0.8125rem)] absolute z-1"
        role="menu"
        aria-label="更多"
      >
        <p
          v-if="canRestore() && asset.restore_error"
          class="note text-[rgba(235,235,245,0.6)] mx-3 mb-0.5 mt-1 max-w-60 whitespace-normal text-13"
        >
          无法重新下载：{{ asset.restore_error }}
        </p>
        <button
          v-if="canRestore()"
          type="button"
          role="menuitem"
          class="text-white px-3 viewer-menu-item"
          @click="restore"
        >
          {{ restoreLabel(asset) }}
        </button>
        <a
          v-if="source"
          role="menuitem"
          class="text-white px-3 viewer-menu-item no-underline"
          :href="source"
          target="_blank"
          rel="noopener noreferrer"
          @click="open = false"
          >在原站查看</a
        >
      </div>
    </template>
  </div>
</template>
