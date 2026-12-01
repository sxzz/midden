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
  <div class="quality" @keydown="keydown">
    <button
      type="button"
      class="quality-button"
      aria-label="画质"
      :title="`画质 · ${state.active?.label ?? '自动'}`"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="open = !open"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <rect x="1.5" y="4.5" width="21" height="15" rx="3" />
        <path d="M6 9v6m5-6v6m-5-3h5m3-3h1.5a3 3 0 0 1 0 6H14z" />
      </svg>
    </button>
    <div v-if="open" class="quality-menu" role="menu" aria-label="画质">
      <button
        v-for="item in items"
        :key="item.key"
        type="button"
        role="menuitemradio"
        :aria-checked="checked === item.key"
        @click="pick(item.key)"
      >
        <span class="check" aria-hidden="true">{{
          checked === item.key ? '✓' : ''
        }}</span>
        {{ item.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.quality {
  position: relative;
}
.quality-button {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border-radius: 22px;
  color: #fff;
  transition:
    transform 220ms cubic-bezier(0.32, 0.72, 0, 1),
    background-color 160ms ease;
}
.quality-button:active,
.quality-button[aria-expanded='true'] {
  background-color: rgba(255, 255, 255, 0.16);
}
.quality-button:active {
  transform: scale(0.94);
}
.quality-button:focus-visible,
.quality-menu button:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}
.quality-menu {
  position: absolute;
  top: calc(100% + 13px);
  right: -3px;
  z-index: 1;
  min-width: 140px;
  padding: 6px;
  border-radius: 18px;
  background-color: rgba(34, 34, 36, 0.94);
  box-shadow:
    inset 0 0 0 0.5px rgba(255, 255, 255, 0.12),
    0 12px 36px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(26px) saturate(180%);
  -webkit-backdrop-filter: blur(26px) saturate(180%);
  pointer-events: auto;
}
.quality-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 0 12px 0 8px;
  border-radius: 12px;
  color: #fff;
  font-size: 16px;
  white-space: nowrap;
}
.quality-menu button:active {
  background-color: rgba(255, 255, 255, 0.12);
}
.check {
  width: 16px;
  text-align: center;
}
@media (prefers-reduced-motion: reduce) {
  .quality-button {
    transition: none;
  }
}
</style>
