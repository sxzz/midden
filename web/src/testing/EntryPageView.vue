<script setup vapor lang="ts">
import { onActivated, onDeactivated, watch } from 'vue'
import { useEntryId } from '../entry-state'
// A view for EntryPage.test: says what happens to it through `record`.
const props = defineProps<{
  name: string
  shown: string
  record: (line: string) => void
}>()
const entry = useEntryId()
props.record(`setup ${props.name} in ${entry()}`)
watch(
  () => props.shown,
  (value) => props.record(`${props.name} sees ${value}`),
)
onActivated(() => props.record(`shown ${props.name}`))
onDeactivated(() => props.record(`hidden ${props.name}`))
</script>

<template>
  <p class="view">{{ name }} <slot name="actions" /></p>
</template>
