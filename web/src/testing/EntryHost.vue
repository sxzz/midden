<script setup vapor lang="ts">
import { provideEntry } from '../entry-state'
import type { Component } from 'vue'
// For tests of entry-state: `is` set up inside a page's frame for `entry`,
// as EntryPage frames a view, or outside any frame without one.
const props = defineProps<{ entry?: () => string; is: Component }>()
if (props.entry) provideEntry(props.entry)
</script>

<template>
  <component :is="is" />
</template>
