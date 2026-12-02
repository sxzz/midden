<script setup vapor lang="ts">
const BUTTON =
  'min-h-8 rounded-full bg-fill px-3 text-link disabled:opacity-50 not-disabled:active:opacity-70'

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
  <div
    class="folder-status bg-card flex flex-wrap gap-2 shadow-[0_0_0_1px_var(--card-edge)] items-center text-14"
    :class="
      aside
        ? 'mb-4 rounded-2xl py-2.5 pl-4 pr-2.5'
        : 'mb-3 mx-gutter rounded py-2 pl-3.5 pr-2'
    "
    role="status"
  >
    <span class="text-subtle mr-auto">筛选条件已修改</span>
    <button
      type="button"
      :class="BUTTON"
      :disabled="busy"
      @click="emit('saveAs')"
    >
      另存为
    </button>
    <button
      type="button"
      class="font-semibold"
      :class="BUTTON"
      :disabled="busy"
      @click="emit('save')"
    >
      保存条件
    </button>
  </div>
</template>
