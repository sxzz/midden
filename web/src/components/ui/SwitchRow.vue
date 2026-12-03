<script setup vapor lang="ts">
// An option of what a sheet is about to do: a row with a switch, in a
// grouped card of its own, as settings' rows.
import ListSection from './ListSection.vue'
defineProps<{ label: string; disabled?: boolean }>()
const checked = defineModel<boolean>({ required: true })
</script>

<template>
  <ListSection class="mt-3 !mb-0">
    <label
      class="px-inset py-2.5 pressable flex gap-3 min-h-12 cursor-pointer items-center justify-between text-15"
    >
      <span class="min-w-0 wrap-anywhere">{{ label }}</span>
      <input
        v-model="checked"
        class="switch-control"
        type="checkbox"
        role="switch"
        :disabled="disabled"
      />
    </label>
  </ListSection>
</template>
