<script setup vapor lang="ts">
import BackLink from './BackLink.vue'
// Back button in a page's header, as X has it: a round arrow at its leading edge,
// the same on a phone and a desktop, in the library and behind a public
// link.
</script>

<template>
  <BackLink class="back-button" aria-label="返回" title="返回">
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  </BackLink>
</template>

<style scoped>
.back-button {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  margin: 0 12px 0 -10px;
  border-radius: 50%;
  color: var(--text);
}
.back-button:active {
  background: var(--fill);
}
.back-button:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}
@media (hover: hover) {
  .back-button:hover {
    background: var(--fill);
  }
}
</style>
