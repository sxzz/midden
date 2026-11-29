<script setup vapor lang="ts">
import type { Verification } from '@midden/shared'
defineProps<{ kind: Exclude<Verification, false> }>()
</script>

<template>
  <svg
    class="badge"
    :class="kind"
    role="img"
    aria-label="已认证"
    viewBox="0 0 20 20"
  >
    <circle cx="10" cy="10" r="9" fill="currentColor" />
    <path
      d="m5.5 10 3 3 6-6"
      fill="none"
      stroke="white"
      stroke-width="2"
      stroke-linejoin="round"
    />
  </svg>
</template>

<style scoped>
.badge {
  width: 1em;
  height: 1em;
  flex: none;
  align-self: center;
  margin-left: 2px;
  color: #1976ce;
}
.organization {
  color: #a97600;
}
.government {
  color: #687987;
}
</style>
