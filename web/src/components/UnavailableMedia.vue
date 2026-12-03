<script setup vapor lang="ts">
import { computed } from 'vue'
import { unavailableNote } from '../presentation'
import type { Asset } from '../api'

// Media the platform lists but no longer serves gets no tile, only this
// line under the post's media; a post page gives the reasons as well.
const props = defineProps<{ assets: readonly Asset[]; reasons?: boolean }>()
const note = computed(() => unavailableNote(props.assets, props.reasons))
</script>

<template>
  <p
    v-if="note"
    class="unavailable-media text-subtle leading-[1.4] mx-0 mb-0 mt-2.5 flex gap-1 items-start text-13"
  >
    <!-- On the first line's centre, as the photo tags' line. -->
    <span
      class="i-lucide-image-off mt-0.5 shrink-0 size-3.5"
      aria-hidden="true"
    />
    <span class="min-w-0">{{ note }}</span>
  </p>
</template>
