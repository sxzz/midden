<script setup vapor lang="ts">
import type { Condition } from '../filter-card'
// The basic mode's summary of a list's filters: a chip per condition, each
// removed by its own ×, the others staying.
defineProps<{ conditions: Condition[] }>()
</script>

<template>
  <ul
    class="condition-chips m-0 p-0 list-none flex flex-wrap gap-1.5"
    aria-label="当前条件"
  >
    <li
      v-for="condition in conditions"
      :key="condition.key"
      class="text-link pl-2.5 pr-0.5 rounded-full bg-link/12 inline-flex max-w-full min-h-7 items-center text-13"
    >
      <span class="leading-[1.3] py-1 [overflow-wrap:anywhere]">{{
        condition.label
      }}</span><button
        type="button"
        class="text-link rounded-full pressable flex-none grid size-6 place-items-center"
        :aria-label="`移除条件：${condition.label}`"
        @click="condition.remove()"
      >
        <span class="i-lucide-x size-3.5" aria-hidden="true" />
      </button>
    </li>
  </ul>
</template>
