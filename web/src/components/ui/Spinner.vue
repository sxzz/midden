<script setup vapor lang="ts">
defineProps<{ label: string }>()
</script>

<template>
  <span
    class="spinner align-[-0.1875rem] border-[color-mix(in_srgb,currentColor_22%,transparent)] border-2 border-t-current rounded-full border-solid flex-none size-4 inline-block"
    role="status"
    :aria-label="label"
  />
</template>

<style scoped>
.spinner {
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinner {
    animation-duration: 2.4s;
  }
}
</style>
