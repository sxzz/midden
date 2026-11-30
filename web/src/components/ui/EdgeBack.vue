<script setup lang="ts">
import { onUnmounted, shallowRef, useTemplateRef } from 'vue'
import { haptic } from '../../haptics'
// 返回 by a swipe from the left edge, for Telegram on an iPhone, which has
// no gesture of its own for it (Android's back gesture already presses
// Telegram's 返回). A strip along the edge takes the touches that start
// there: the page stays put, and a round arrow comes out of the edge with
// the finger, filled, with a tap, once letting go goes back. A tap on the strip reaches
// what is under it.
const emit = defineEmits<{ back: [] }>()
const strip = useTemplateRef<HTMLElement>('strip')
/** How far the finger travels for the arrow to come out whole. */
const REACH = 72
/** Faster than this (px/ms) to the right goes back from half the reach. */
const FLING = 0.5
const shown = shallowRef(0)
const top = shallowRef(0)
const ready = shallowRef(false)
let pointer: number | undefined
let startX = 0
let startY = 0
let startTime = 0
let dragging = false
let lastX = 0
let lastTime = 0
let speed = 0
function reset() {
  pointer = undefined
  dragging = false
  shown.value = 0
  ready.value = false
}
onUnmounted(reset)
function start(event: PointerEvent) {
  if (
    !event.isPrimary ||
    pointer !== undefined ||
    document.querySelector('dialog[open], .pswp--open')
  )
    return
  pointer = event.pointerId
  startX = lastX = event.clientX
  startY = event.clientY
  startTime = lastTime = event.timeStamp
  speed = 0
  strip.value?.setPointerCapture(pointer)
}
function move(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  const dx = event.clientX - startX
  if (!dragging) {
    // Up or down first: the page scrolls (touch-action) and this ends.
    if (Math.abs(event.clientY - startY) > Math.max(8, dx)) return reset()
    if (dx < 8) return
    dragging = true
  }
  const elapsed = event.timeStamp - lastTime
  if (elapsed > 0) speed = (event.clientX - lastX) / elapsed
  lastX = event.clientX
  lastTime = event.timeStamp
  shown.value = Math.min(1, Math.max(0, dx) / REACH)
  top.value = event.clientY
  const now = shown.value === 1
  if (now && !ready.value) haptic('impact')
  ready.value = now
}
function finish(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  const back =
    event.type === 'pointerup' &&
    dragging &&
    (ready.value || (speed > FLING && shown.value >= 0.5))
  const tapped =
    event.type === 'pointerup' && !dragging && event.timeStamp - startTime < 500
  reset()
  if (back) emit('back')
  else if (tapped) passOn(event.clientX, event.clientY)
}
function passOn(x: number, y: number) {
  const under = document
    .elementsFromPoint(x, y)
    .find((el) => el !== strip.value && el instanceof HTMLElement)
  if (under instanceof HTMLElement) under.click()
}
</script>

<template>
  <div
    ref="strip"
    aria-hidden="true"
    class="edge-back"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="finish"
  />
  <div
    class="edge-arrow"
    :class="{ ready, moving: shown > 0 }"
    :style="{ '--shown': shown, '--top': `${top}px` }"
    aria-hidden="true"
  >
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  </div>
</template>

<style scoped>
.edge-back {
  position: fixed;
  inset: 0 auto 0 0;
  width: calc(var(--app-inset-left) + 16px);
  z-index: 30;
  touch-action: pan-y;
}
/* Out of sight left of the edge until the finger draws it out. */
.edge-arrow {
  position: fixed;
  top: clamp(
    var(--app-inset-top) + 8px,
    var(--top) - 20px,
    100dvh - var(--app-inset-bottom) - 48px
  );
  left: var(--app-inset-left);
  z-index: 30;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--sheet-card);
  color: var(--text);
  box-shadow:
    0 0 0 0.5px var(--separator),
    0 2px 10px rgba(0, 0, 0, 0.14);
  pointer-events: none;
  opacity: 0;
  translate: calc(var(--shown) * 52px - 44px) 0;
  scale: calc(0.7 + var(--shown) * 0.3);
  transition:
    translate 200ms ease,
    scale 200ms ease,
    opacity 200ms ease,
    background-color 120ms ease,
    color 120ms ease;
}
/* Following the finger: no lag behind it. */
.edge-arrow.moving {
  opacity: 1;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}
.edge-arrow.ready {
  background: var(--link);
  color: #fff;
}
@media (prefers-reduced-motion: reduce) {
  .edge-arrow {
    transition: none;
  }
}
</style>
