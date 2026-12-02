<script setup vapor lang="ts">
defineProps<{ open?: boolean }>()
</script>

<template>
  <!-- A fixed square with room around the arrow: rotating inside it can never
       nudge the arrow sideways, so every chevron in the app sits on the same
       optical centre. -->
  <span
    class="chevron text-subtle flex-none grid size-6 transition-transform duration-150 place-items-center motion-reduce:transition-none"
    :class="{ 'rotate-180 open': open }"
    aria-hidden="true"
  >
    <span class="i-lucide-chevron-down size-5" />
  </span>
</template>
