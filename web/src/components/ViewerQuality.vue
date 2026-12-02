<script setup vapor lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import type { VideoSource } from '../video-source'
const props = defineProps<{ source: VideoSource }>()
const open = shallowRef(false)
const state = computed(() => props.source.state.value)
// Local copy (our file, the default), Auto, then the platform's sizes.
const items = computed(() => {
  const choices = state.value.choices.map(({ key, label }) => ({ key, label }))
  const saved = choices.filter((choice) => choice.key === 'saved')
  return [
    ...saved,
    { key: 'auto', label: '自动' },
    ...choices.filter((choice) => choice.key !== 'saved'),
  ]
})
// The mode picked; local copy with no file here plays the platform's largest,
// which is then the one checked.
const checked = computed(() =>
  items.value.some((item) => item.key === state.value.mode)
    ? state.value.mode
    : state.value.active?.key,
)
function pick(key: string) {
  open.value = false
  props.source.select(key)
}
// A press anywhere else puts the menu away.
function away(event: PointerEvent) {
  if (!(event.target as Element).closest('.quality')) open.value = false
}
watch(open, (now) => {
  if (now) document.addEventListener('pointerdown', away, true)
  else document.removeEventListener('pointerdown', away, true)
})
watch(
  () => props.source,
  () => {
    open.value = false
  },
)
onBeforeUnmount(() => document.removeEventListener('pointerdown', away, true))
function keydown(event: KeyboardEvent) {
  // Escape closes the menu, not the viewer.
  if (event.key !== 'Escape' || !open.value) return
  event.preventDefault()
  event.stopPropagation()
  open.value = false
}
</script>

<template>
  <div class="quality relative" @keydown="keydown">
    <button
      type="button"
      class="viewer-button active:(bg-white/16 scale-94) aria-expanded:bg-white/16"
      aria-label="画质"
      :title="`画质 · ${state.active?.label ?? '自动'}`"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="i-lucide-hd size-5" aria-hidden="true" />
    </button>
    <div
      v-if="open"
      class="viewer-menu min-w-35 right--0.75 top-[calc(100%+0.8125rem)] absolute z-1"
      role="menu"
      aria-label="画质"
    >
      <button
        v-for="item in items"
        :key="item.key"
        type="button"
        role="menuitemradio"
        class="text-white pl-2 pr-3 viewer-menu-item gap-2"
        :aria-checked="checked === item.key"
        @click="pick(item.key)"
      >
        <span class="text-center w-4" aria-hidden="true">{{
          checked === item.key ? '✓' : ''
        }}</span>
        {{ item.label }}
      </button>
    </div>
  </div>
</template>
