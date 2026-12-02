<script setup vapor lang="ts">
// Refresh: read what a view shows again, with the filters it has. What is on
// screen stays while the new read runs (stale-while-revalidate); only the
// button turns, so nothing flashes and the scroll position holds. An icon
// alone (its name in aria-label and the tooltip), last in its toolbar:
// right of the layout switcher where there is one.
const props = defineProps<{ busy?: boolean }>()
const emit = defineEmits<{ refresh: [] }>()
function click() {
  if (!props.busy) emit('refresh')
}
</script>

<template>
  <button
    type="button"
    class="text-link rounded-full inline-flex flex-none size-8.5 [transition:background_120ms_ease] items-center justify-center aria-[busy=true]:(text-subtle cursor-progress) [&:not([aria-busy=true])]:pressable motion-reduce:transition-none"
    aria-label="刷新"
    title="刷新"
    :aria-busy="busy ? 'true' : 'false'"
    :aria-disabled="busy ? 'true' : undefined"
    @click="click"
  >
    <span
      class="i-lucide-rotate-cw size-4.5"
      :class="{ turning: busy }"
      aria-hidden="true"
    />
  </button>
</template>

<!-- Busy: grey and not clickable. Not `disabled`, which would drop the focus
     of a keyboard that pressed it. Without motion the colour is all it shows. -->
<style scoped>
.turning {
  animation: turn 0.9s linear infinite;
}
@keyframes turn {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .turning {
    animation: none;
  }
}
</style>
