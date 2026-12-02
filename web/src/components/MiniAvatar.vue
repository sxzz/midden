<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import type { GraphNodeView } from '../graph'
// A small round avatar of an account in a comparison: its picture, or its
// initial when it has none, is sensitive, or fails to load.
defineProps<{ view: GraphNodeView; size?: number }>()
const broken = shallowRef(false)
</script>

<template>
  <span
    class="align-middle rounded-full bg-fill flex-none inline-grid size-[var(--size)] place-items-center overflow-hidden"
    :style="{ '--size': `${(size ?? 20) / 16}rem` }"
    :title="view.label"
  >
    <img
      v-if="view.image && !broken"
      :src="view.image"
      class="size-full object-cover"
      alt=""
      loading="lazy"
      decoding="async"
      referrerpolicy="no-referrer"
      @error="broken = true"
    />
    <span
      v-else
      class="leading-none font-semibold [font-size:calc(var(--size)*0.45)]"
      aria-hidden="true"
      >{{ view.initial }}</span
    >
  </span>
</template>
