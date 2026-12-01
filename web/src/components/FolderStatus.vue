<script setup vapor lang="ts">
// A folder whose filters were changed: Save As or Save Filter. Above the list,
// or at the top of the sidebar, over its filter card, while there is one.
defineProps<{
  busy: boolean
  /** In the sidebar, a box as its others are. */
  aside?: boolean
}>()
const emit = defineEmits<{ saveAs: []; save: [] }>()
</script>

<template>
  <div class="folder-status" :class="{ aside }" role="status">
    <span class="folder-status-text">筛选条件已修改</span>
    <button type="button" :disabled="busy" @click="emit('saveAs')">
      另存为
    </button>
    <button
      type="button"
      class="primary"
      :disabled="busy"
      @click="emit('save')"
    >
      保存条件
    </button>
  </div>
</template>

<style scoped>
.folder-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0 var(--gutter) 12px;
  padding: 8px 8px 8px 14px;
  border-radius: var(--radius);
  background: var(--card);
  box-shadow: 0 0 0 1px var(--card-edge);
  font-size: 14px;
}
.folder-status.aside {
  margin: 0 0 16px;
  padding: 10px 10px 10px 16px;
  border-radius: 16px;
}
.folder-status-text {
  margin-right: auto;
  color: var(--subtle);
}
.folder-status button {
  min-height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  color: var(--link);
  background: var(--fill);
}
.folder-status .primary {
  font-weight: 600;
}
.folder-status button:disabled {
  opacity: 0.5;
}
.folder-status button:active:not(:disabled) {
  opacity: 0.7;
}
</style>
