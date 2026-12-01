<script setup vapor lang="ts">
import TightText from './TightText.vue'
import type { RichPart } from '../../rich-text'
// Text with its links (richText): an address, a mention or a hashtag is a
// link, another site's in a new tab; the app's own go through the router
// (followInternalLink). Mentions and hashtags stay tight, as TightText keeps
// the rest.
defineProps<{ parts: RichPart[] }>()
</script>

<template>
  <template v-for="(part, index) in parts" :key="index"
    ><a
      v-if="part.href"
      class="rich-link"
      :class="{ tight: part.kind !== 'url' }"
      :href="part.href"
      :target="part.external ? '_blank' : undefined"
      :rel="part.external ? 'noopener noreferrer' : undefined"
      ><mark v-if="part.mark">{{ part.text }}</mark
      ><template v-else>{{ part.text }}</template></a
    ><mark v-else-if="part.mark"><TightText :text="part.text" /></mark
    ><TightText v-else :text="part.text"
  /></template>
</template>

<style>
.rich-link {
  color: var(--link);
  text-decoration: none;
  overflow-wrap: anywhere;
}
@media (hover: hover) {
  .rich-link:hover {
    text-decoration: underline;
  }
}
.rich-link:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 1px;
  border-radius: 3px;
}
</style>
