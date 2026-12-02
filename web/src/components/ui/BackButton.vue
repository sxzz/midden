<script setup vapor lang="ts">
import BackLink from './BackLink.vue'
// Back button in a page's header, as X has it: a round arrow at its leading edge,
// the same on a phone and a desktop, in the library and behind a public
// link.
</script>

<template>
  <BackLink
    class="back-button text-text ml--2.5 mr-3 rounded-full pressable flex-none grid size-11 place-items-center"
    aria-label="返回"
    title="返回"
  >
    <span class="i-lucide-arrow-left size-5.5" aria-hidden="true" />
  </BackLink>
</template>
