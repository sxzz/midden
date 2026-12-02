<script setup vapor lang="ts">
import { computed } from 'vue'
import { detailTitles, type DetailKind } from '../../titles'
import AppLink from './AppLink.vue'
// The viewer's link to the post (or account) it shows, an icon in its
// action capsule named as that page is; `navigate` closes the viewer.
const props = defineProps<{ href: string; kind: DetailKind }>()
const label = computed(() => `查看${detailTitles[props.kind]}`)
const emit = defineEmits<{ navigate: [] }>()
</script>

<template>
  <AppLink
    class="viewer-button active:(bg-white/16 scale-90)"
    :href="href"
    :aria-label="label"
    :title="label"
    @navigate="emit('navigate')"
  >
    <span class="i-lucide-square-menu size-5.25" aria-hidden="true" />
  </AppLink>
</template>
