<script setup vapor lang="ts">
import {
  isRemoved,
  isRestoring,
  removedLabel,
  restoreLabel,
} from '../presentation'
import type { Asset } from '../api'
// Removed media the viewer shows from the platform: what it is, whether the
// platform's copy could not be had either, and the restore where the page
// offers it (the owner's post page).
defineProps<{
  asset: Asset
  /** The platform's copy failed: the kept thumbnail is shown instead. */
  unloadable?: boolean
  restorable?: boolean
}>()
const emit = defineEmits<{ restore: [asset: Asset] }>()
</script>

<template>
  <div class="glass removed-note" role="status">
    <span>{{ isRestoring(asset) ? '下载中' : removedLabel(asset) }}</span>
    <span v-if="unloadable" class="unloadable">无法加载</span>
    <button
      v-if="restorable && isRemoved(asset)"
      type="button"
      class="restore"
      @click="emit('restore', asset)"
    >
      {{ restoreLabel(asset) }}
    </button>
  </div>
</template>

<style scoped>
.removed-note {
  position: absolute;
  top: calc(env(safe-area-inset-top, 0px) + 68px);
  left: 50%;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100% - 28px);
  min-height: 36px;
  padding: 4px 6px 4px 14px;
  transform: translateX(-50%);
  border-radius: 999px;
  background-color: rgba(18, 18, 20, 0.72);
  color: rgba(255, 255, 255, 0.92);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: auto;
}
.removed-note:not(:has(.restore)) {
  padding-right: 14px;
}
.unloadable {
  color: rgba(235, 235, 245, 0.6);
  font-weight: 400;
}
.restore {
  min-height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
}
.restore:active {
  background: rgba(255, 255, 255, 0.24);
}
.restore:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}
</style>
