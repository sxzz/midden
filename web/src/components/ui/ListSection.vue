<script setup vapor lang="ts">
import { useSlots } from 'vue'
defineProps<{ title?: string; footnote?: string; plain?: boolean }>()
// A footnote that holds more than text (a <time>) comes as the slot.
const slots = useSlots()
</script>

<template>
  <section class="section">
    <h2 v-if="title" class="section-title">{{ title }}</h2>
    <div class="section-body" :class="{ plain }"><slot /></div>
    <p v-if="footnote || slots.footnote" class="section-footnote">
      <slot name="footnote">{{ footnote }}</slot>
    </p>
  </section>
</template>

<style scoped>
.section {
  margin: 0 0 22px;
}
.section-title {
  margin: 0 0 8px;
  padding: 0 calc(var(--gutter) + 4px);
  font-size: 15px;
  font-weight: 600;
  color: var(--subtle);
}
.section-body {
  background: var(--card);
  border-radius: var(--radius);
  margin: 0 var(--gutter);
  overflow: hidden;
}
/* Light is one white surface (style.css): a group is a plain list from
   edge to edge between hairlines, as iOS's plain lists and X's settings,
   rather than a card. Dark keeps the lighter cards on the darker page, and
   so does the media viewer, dark whatever the page's theme. */
:root:not(.dark) .section:not(.dark-theme *) > .section-body:not(.plain) {
  /* Its rows start where its heading and footnote do. */
  --inset: calc(var(--gutter) + 4px);
  margin: 0;
  border-radius: 0;
  border-block: 1px solid var(--separator);
}
.section-body.plain {
  background: none;
  border-radius: 0;
  overflow: visible;
}
/* The card clips its rows to its round corners, and so the ring a row
   draws around itself: a row's ring is drawn inside it instead, as round
   as the card, so it meets the card's corners on the first and last row. */
.section-body:not(.plain) > :deep(:focus-visible) {
  outline-offset: -2px;
  border-radius: var(--radius);
}
.section-footnote {
  margin: 8px 0 0;
  padding: 0 calc(var(--gutter) + 4px);
  font-size: 13px;
  line-height: 1.5;
  color: var(--subtle);
}
</style>
