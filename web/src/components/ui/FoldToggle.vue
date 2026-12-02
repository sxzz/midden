<script setup vapor lang="ts">
import ChevronIcon from './ChevronIcon.vue'
// Unfolds a list folded to its first rows (useFold), and folds it again.
defineProps<{
  expanded: boolean
  /** Everything the list holds. */
  count: number
}>()
const emit = defineEmits<{ toggle: [] }>()
</script>

<template>
  <button
    type="button"
    class="fold-toggle text-link mt-1.5 pl-1 rounded-md pressable flex min-h-8 items-center self-start justify-self-start text-13 -ml-1"
    :aria-expanded="expanded"
    @click="emit('toggle')"
  >
    {{ expanded ? '收起' : `全部${count}个` }}<ChevronIcon :open="expanded" />
  </button>
</template>
