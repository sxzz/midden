<script setup vapor lang="ts">
import { viewerLabels, type ViewerRelation } from '../graph'
// The viewer's badge on an avatar in lists and cards, drawn as the graph
// draws it: a heart for a mutual follow, a check when the viewer follows,
// an outlined dot when the account follows the viewer.
defineProps<{ relation: ViewerRelation }>()
</script>

<template>
  <span
    class="viewer-mark rounded-full inline-grid size-4.5 [--mark:#d6336c] place-items-center dark:[--mark:#ff6b9a]"
    :class="[
      relation,
      relation === 'follower'
        ? 'bg-card shadow-[inset_0_0_0_2px_var(--mark),0_0_0_2px_var(--card)]'
        : 'bg-[var(--mark)] shadow-[0_0_0_2px_var(--card)]',
    ]"
    role="img"
    :aria-label="viewerLabels[relation]"
  >
    <svg class="size-full" viewBox="0 0 20 20" aria-hidden="true">
      <path
        v-if="relation === 'mutual'"
        class="fill-card"
        d="M10 15.1C6.4 12.2 4.4 10.3 4.4 8.1c0-1.7 1.3-3 2.9-3 1.1 0 2.1.6 2.7 1.5.6-.9 1.6-1.5 2.7-1.5 1.6 0 2.9 1.3 2.9 3 0 2.2-2 4.1-5.6 7z"
      />
      <path
        v-else-if="relation === 'following'"
        class="[stroke-linecap:round] [stroke-linejoin:round] [stroke-width:2.4] fill-none stroke-card"
        d="M5.6 10.2 8.6 13.2 14.4 6.8"
      />
      <circle v-else class="fill-[var(--mark)]" cx="10" cy="10" r="3.2" />
    </svg>
  </span>
</template>
