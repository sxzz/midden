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
      {{ title }}<slot name="title-note" />
    </h2>
    <div
      class="section-body mx-gutter"
      :class="plain ? 'plain' : 'card card-surface overflow-hidden'"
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
/* The card clips its rows to its round corners, and so the ring a row
   draws around itself: a row's ring is drawn inside it instead, as round
   as the card, so it meets the card's corners on the first and last row;
   a ListRow with buttons of its own is a box holding the row. */
.card > :deep(:focus-visible),
.card > :deep(.list-row > .row:focus-visible) {
  outline-offset: -2px;
  border-radius: var(--radius);
}
</style>
