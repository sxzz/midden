<script setup vapor lang="ts">
// The navigation's icons, and bolder or filled for the page shown, as X
// marks the open tab; the bottom bar and the desktop rail share them. The
// caller sizes it (`size-6`).
defineProps<{
  name: 'explore' | 'relations' | 'settings' | 'captures'
  active?: boolean
}>()
// Lucide has no graph of three people; the local collection draws it.
const ICONS = {
  explore: ['i-lucide-search', 'i-lucide-bold-search'],
  relations: ['i-midden-relations', 'i-midden-relations-filled'],
  captures: ['i-lucide-arrow-down-to-line', 'i-lucide-bold-arrow-down-to-line'],
  settings: ['i-lucide-settings', 'i-lucide-bold-settings'],
} as const
</script>

<template>
  <span
    :class="ICONS[name][active ? 1 : 0]"
    aria-hidden="true"
    :data-active="active ? '' : undefined"
  />
</template>
