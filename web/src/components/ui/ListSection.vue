<script setup vapor lang="ts">
import { useSlots } from 'vue'
defineProps<{ title?: string; footnote?: string; plain?: boolean }>()
// A footnote that holds more than text (a <time>) comes as the slot.
const slots = useSlots()
</script>

<template>
  <section class="section mb-5.5">
    <h2
      v-if="title"
      class="section-title text-subtle font-semibold mb-2 mt-0 px-heading text-15"
    >
      {{ title }}
    </h2>
    <div
      class="section-body mx-gutter"
      :class="plain ? 'plain' : 'card overflow-hidden rounded bg-card'"
    >
      <slot />
    </div>
    <p
      v-if="footnote || slots.footnote"
      class="section-footnote text-subtle leading-[1.5] mb-0 mt-2 px-heading text-13"
    >
      <slot name="footnote">{{ footnote }}</slot>
    </p>
  </section>
</template>

<style scoped>
/* Light is one white surface (style.css): a group is a plain list from
   edge to edge between hairlines, as iOS's plain lists and X's settings,
   rather than a card. Dark keeps the lighter cards on the darker page, and
   so does the media viewer, dark whatever the page's theme. */
:root:not(.dark) .section:not(.dark-theme *) > .card {
  /* Its rows start where its heading and footnote do. */
  --inset: calc(var(--gutter) + 0.25rem);
  margin: 0;
  border-radius: 0;
  border-block: 1px solid var(--separator);
}
/* The card clips its rows to its round corners, and so the ring a row
   draws around itself: a row's ring is drawn inside it instead, as round
   as the card, so it meets the card's corners on the first and last row. */
.card > :deep(:focus-visible) {
  outline-offset: -2px;
  border-radius: var(--radius);
}
</style>
