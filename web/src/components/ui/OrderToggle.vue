<script setup vapor lang="ts">
import { computed } from 'vue'
/**
 * A list's sort direction as one button that says the direction shown and
 * turns it over: two choices need no picker. Its name says what it sets
 * and the direction now, as its label does; the look is the caller's.
 */
const props = defineProps<{
  /** How each direction reads for the order chosen (`从新到旧`). */
  names: { desc: string; asc: string }
}>()
const order = defineModel<string>({ required: true })
const name = computed(() =>
  order.value === 'asc' ? props.names.asc : props.names.desc,
)
</script>

<template>
  <button
    type="button"
    class="inline-flex gap-1 whitespace-nowrap items-center"
    :aria-label="`排序方向：${name}`"
    @click="order = order === 'asc' ? 'desc' : 'asc'"
  >
    <span
      :class="
        order === 'asc'
          ? 'i-lucide-arrow-up-narrow-wide'
          : 'i-lucide-arrow-down-wide-narrow'
      "
      class="size-4"
      aria-hidden="true"
    />{{ name }}
  </button>
</template>
