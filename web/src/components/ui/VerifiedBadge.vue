<script setup vapor lang="ts">
import type { Verification } from '@midden/shared'
defineProps<{ kind: Exclude<Verification, false> }>()
// `kind` stays as a class for tests and callers that select it.
const COLOUR = {
  individual: 'text-[#1976ce]',
  organization: 'text-[#a97600]',
  government: 'text-[#687987]',
} as const
</script>

<template>
  <!-- Two colours (the white check on the badge): not a mask icon. -->
  <svg
    class="ml-0.5 flex-none size-[1em] self-center"
    :class="[kind, COLOUR[kind]]"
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
