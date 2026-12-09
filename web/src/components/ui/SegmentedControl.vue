<script setup vapor lang="ts">
import { useId } from 'vue'
// One of a few values, all in view: a row of segments, the chosen one
// raised. Radio buttons underneath, so arrows move between them and a
// screen reader reads a group. Compact, for the sidebar's filter card.
// Segments share the width equally but never get narrower than their
// label: a caller gives the group room (or lets it wrap to a line of its
// own), and where even that is too narrow the row scrolls rather than
// letting the labels run into each other. Each is as wide as its label in
// bold, so choosing one moves nothing.
defineProps<{
  /** Names the group; the visible heading is the caller's. */
  label: string
  options: readonly { value: string; label: string }[]
}>()
const model = defineModel<string>({ required: true })
const name = useId()
</script>

<template>
  <div
    class="p-0.5 rounded-[0.5625rem] bg-fill flex gap-0.5 [scrollbar-width:none] overflow-x-auto"
    role="radiogroup"
    :aria-label="label"
  >
    <label
      v-for="option in options"
      :key="option.value"
      :data-label="option.label"
      class="segment px-2 rounded-[0.4375rem] flex-[1_1_0] grid min-h-7 cursor-pointer whitespace-nowrap [transition:background_120ms_ease,color_120ms_ease] place-items-center relative text-13 after:(font-semibold invisible content-[attr(data-label)] [grid-area:1/1]) motion-reduce:transition-none"
      :class="
        model === option.value
          ? 'bg-card text-text font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.12)]'
          : 'text-subtle active:text-text hover:text-text'
      "
      ><input
        v-model="model"
        type="radio"
        :name="name"
        class="opacity-0 pointer-events-none absolute"
        :value="option.value"
      /><span class="[grid-area:1/1]">{{ option.label }}</span></label
    >
  </div>
</template>

<style scoped>
/* The ring follows the segment, inside the group's rounded edge. */
.segment:has(input:focus-visible) {
  outline: 2px solid var(--link);
  outline-offset: -2px;
}
</style>
