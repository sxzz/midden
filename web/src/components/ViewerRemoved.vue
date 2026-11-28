<script setup vapor lang="ts">
import { onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { call, client, errorText, type Asset } from '../api'
import { toast } from '../composables/useToast'
import { mediaRemovals } from '../media-removals'
import { isRemoved, isRestoring, restoreLabel } from '../presentation'
import { shareSlug } from '../share'
import { can } from '../user'
// The viewer's toolbar part for media not saved here (已移除, or 下载中 after
// a restore), shown from the platform: a small badge, and a ⋯ menu with
// 恢复 and 在原站查看. Nothing covers the media.
const props = defineProps<{
  asset: Asset
  /** The collection it belongs to, which a restore names. */
  collection?: string
  /** The post on the platform. */
  source?: string
  /** The platform's copy failed: the kept thumbnail is shown instead. */
  unloadable?: boolean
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
 * 恢复 / 恢复下载: the original comes back as it was, linked back at once or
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
    toast(errorText(error))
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
  <div class="removed-actions" @keydown="keydown">
    <span
      class="badge"
      role="img"
      :aria-label="
        isRestoring(asset)
          ? '下载中'
          : unloadable
            ? '已移除，无法加载'
            : '已移除'
      "
      >{{
        isRestoring(asset) ? '下载中' : unloadable ? '无法加载' : '已移除'
      }}</span
    >
    <template v-if="canRestore() || source">
      <button
        ref="more"
        type="button"
        class="more"
        aria-label="更多"
        title="更多"
        aria-haspopup="menu"
        :aria-expanded="open"
        @click="open = !open"
      >
        <svg
          class="icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="currentColor"
        >
          <circle cx="5.5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="18.5" cy="12" r="1.6" />
        </svg>
      </button>
      <div v-if="open" class="menu" role="menu" aria-label="更多">
        <p v-if="canRestore() && asset.restore_error" class="note">
          无法重新下载：{{ asset.restore_error }}
        </p>
        <button
          v-if="canRestore()"
          type="button"
          role="menuitem"
          @click="restore"
        >
          {{ restoreLabel(asset) }}
        </button>
        <a
          v-if="source"
          role="menuitem"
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

<style scoped>
.removed-actions {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
}
.badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  color: rgba(255, 255, 255, 0.92);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.more {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border-radius: 50%;
  color: #fff;
  transition:
    transform 220ms cubic-bezier(0.32, 0.72, 0, 1),
    background-color 160ms ease;
}
.more:active,
.more[aria-expanded='true'] {
  background-color: rgba(255, 255, 255, 0.16);
}
.more:active {
  transform: scale(0.9);
}
.icon {
  display: block;
  width: 21px;
  height: 21px;
}
.menu {
  position: absolute;
  top: calc(100% + 13px);
  right: -3px;
  z-index: 1;
  min-width: 176px;
  padding: 6px;
  border-radius: 18px;
  background-color: rgba(34, 34, 36, 0.94);
  box-shadow:
    inset 0 0 0 0.5px rgba(255, 255, 255, 0.12),
    0 12px 36px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(26px) saturate(180%);
  -webkit-backdrop-filter: blur(26px) saturate(180%);
  pointer-events: auto;
}
.menu button,
.menu a {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 12px;
  color: #fff;
  font-size: 16px;
  text-decoration: none;
  white-space: nowrap;
}
.note {
  max-width: 240px;
  margin: 4px 12px 2px;
  color: rgba(235, 235, 245, 0.6);
  font-size: 13px;
  white-space: normal;
}
.menu button:active,
.menu a:active {
  background-color: rgba(255, 255, 255, 0.12);
}
.more:focus-visible,
.menu button:focus-visible,
.menu a:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .more {
    transition: none;
  }
}
</style>
