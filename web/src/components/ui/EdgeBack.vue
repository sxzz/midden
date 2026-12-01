<script setup vapor lang="ts">
import { onMounted, onUnmounted, shallowRef } from 'vue'
import { haptic } from '../../haptics'
// Navigate back by swiping right, for Telegram on an iPhone, which has no gesture of
// its own for it (Android's back gesture already presses Telegram's Back button).
// As in a native app the swipe may start anywhere and curve: once the finger
// has moved a little, mostly rightward means back and mostly up or down is
// the page's scroll. The page stays put; a round arrow comes out of the left
// edge with the finger, filled with a tap once letting go goes back, which a
// quick flick does sooner. While mounted, <html> leaves sideways pans to the
// page (`swipe-back`, style.css), so the browser does not take them over.
// Touches that are someone else's are left alone: see `taken`.
const emit = defineEmits<{ back: [] }>()
/** How far the finger moves before the gesture is decided. */
const SLOP = 10
/** Faster than this (px/ms) to the right goes back from half the reach. */
const FLING = 0.5
/** How far the finger travels for the arrow to come out whole. */
const reach = () => Math.min(120, innerWidth / 3)
const shown = shallowRef(0)
const top = shallowRef(0)
const ready = shallowRef(false)
let pointer: number | undefined
let startX = 0
let startY = 0
let swiping = false
let lastX = 0
let lastTime = 0
let speed = 0
let suppressClick = 0

/**
 * Whether a touch at `target` belongs to something with gestures of its
 * own: an open sheet, menu or the media viewer, a field or a slider, a
 * canvas (the relation graph), or anything that scrolls sideways (the
 * folder chips, thumbnail strips), which the browser pans itself.
 */
function taken(target: EventTarget | null) {
  // The toast is a popover that is always up, and no one's gesture.
  if (
    document.querySelector(
      'dialog[open], .pswp--open, :popover-open:not([data-layer="passive"])',
    )
  )
    return true
  if (!(target instanceof Element)) return true
  if (
    target.closest(
      'input, textarea, select, canvas, [contenteditable=""], [contenteditable="true"]',
    )
  )
    return true
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el === document.body || el === document.documentElement) break
    if (el.scrollWidth <= el.clientWidth) continue
    const overflow = getComputedStyle(el).overflowX
    if (overflow === 'auto' || overflow === 'scroll') return true
  }
  // Text being selected keeps the finger.
  return !(getSelection()?.isCollapsed ?? true)
}
function reset() {
  pointer = undefined
  swiping = false
  shown.value = 0
  ready.value = false
}
function down(event: PointerEvent) {
  if (
    event.pointerType !== 'touch' ||
    !event.isPrimary ||
    pointer !== undefined ||
    taken(event.target)
  )
    return
  pointer = event.pointerId
  startX = lastX = event.clientX
  startY = event.clientY
  lastTime = event.timeStamp
  speed = 0
}
function move(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY
  if (!swiping) {
    if (Math.hypot(dx, dy) < SLOP) return
    // Decided once, by the way it set off: up or down is the page's
    // scroll, left is nothing; later drift or a curve does not undo it.
    if (dx <= Math.abs(dy) || getSelection()?.isCollapsed === false)
      return reset()
    swiping = true
  }
  const elapsed = event.timeStamp - lastTime
  if (elapsed > 0)
    speed = 0.6 * ((event.clientX - lastX) / elapsed) + 0.4 * speed
  lastX = event.clientX
  lastTime = event.timeStamp
  shown.value = Math.min(1, Math.max(0, dx) / reach())
  top.value = event.clientY
  const now = shown.value === 1
  if (now && !ready.value) haptic('impact')
  ready.value = now
}
function up(event: PointerEvent) {
  if (event.pointerId !== pointer) return
  const back =
    event.type === 'pointerup' &&
    swiping &&
    (ready.value || (speed > FLING && shown.value >= 0.5))
  // The lift after a swipe is no tap on what it ended over.
  if (swiping) suppressClick = event.timeStamp
  reset()
  if (back) emit('back')
}
function click(event: MouseEvent) {
  if (suppressClick && event.timeStamp - suppressClick < 400) {
    event.preventDefault()
    event.stopPropagation()
  }
  suppressClick = 0
}
const root = document.documentElement
onMounted(() => {
  root.classList.add('swipe-back')
  // Before a menu's own outside press closes it, which would hide that it
  // was open.
  addEventListener('pointerdown', down, { capture: true, passive: true })
  addEventListener('pointermove', move, { passive: true })
  addEventListener('pointerup', up, { passive: true })
  addEventListener('pointercancel', up, { passive: true })
  addEventListener('click', click, true)
})
onUnmounted(() => {
  root.classList.remove('swipe-back')
  removeEventListener('pointerdown', down, true)
  removeEventListener('pointermove', move)
  removeEventListener('pointerup', up)
  removeEventListener('pointercancel', up)
  removeEventListener('click', click, true)
  reset()
})
</script>

<template>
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
