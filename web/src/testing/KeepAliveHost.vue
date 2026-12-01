<script setup vapor lang="ts">
import type { Component } from 'vue'
// A view inside a page cache, as the library's outlet holds its pages, for
// tests of views that rely on it: `viewKey` changes which view is shown.
defineProps<{
  is: Component
  viewKey?: string
  viewProps?: Record<string, unknown>
  max?: number
}>()
</script>

<template>
  <KeepAlive :max="max">
    <component :is="is" :key="viewKey" v-bind="viewProps" />
  </KeepAlive>
</template>
