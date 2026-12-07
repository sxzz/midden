<script setup vapor lang="ts">
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import { haptic } from '../haptics'
import { TEXT_SIZES, textScale, textSize } from '../text-size'
// Text size, as Elk and iOS have it: a slider of steps between a small and a
// large Aa, a dot at each step, the line and the dots up to the chosen one
// in the accent colour. A drag chooses a step and the page takes its size on
// release: every length is rem, so a size applied mid-drag would move and
// resize the slider under the finger. Without a drag (arrow keys, assistive
// technology) the size applies at once.
const applied = computed(() =>
  (TEXT_SIZES as readonly number[]).indexOf(textSize.value),
)
/** The step under the pointer, while it differs from the applied one's. */
const dragged = shallowRef<number>()
const step = computed(() => dragged.value ?? applied.value)
const shownSize = computed(() => TEXT_SIZES[step.value]!)
let dragging = false
let slider: HTMLInputElement | undefined
// Escape ends the drag here, but the browser's own goes on until release.
let cancelled = false

function press(event: PointerEvent) {
  if (event.button !== 0) return
  slider = event.target as HTMLInputElement
  dragging = true
  cancelled = false
  window.addEventListener('keydown', escape, true)
}
function slide(event: Event) {
  const input = event.target as HTMLInputElement
  if (cancelled) {
    input.value = String(step.value)
    return
  }
  const next = Number(input.value)
  if (TEXT_SIZES[next] === undefined || next === step.value) return
  if (dragging) dragged.value = next
  else textSize.value = TEXT_SIZES[next]
  haptic('selection')
}
function end() {
  dragging = false
  dragged.value = undefined
  window.removeEventListener('keydown', escape, true)
}
function release() {
  if (dragged.value !== undefined) textSize.value = TEXT_SIZES[dragged.value]!
  end()
}
function cancel(input: HTMLInputElement) {
  end()
  input.value = String(applied.value)
}
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !slider) return
  event.preventDefault()
  event.stopPropagation()
  cancelled = true
  cancel(slider)
}
onBeforeUnmount(end)
</script>

<template>
  <div
    class="text-subtle px-inset flex gap-3 min-h-15 [--rail:color-mix(in_srgb,var(--text)_18%,transparent)] items-center"
    :style="{ '--filled': step / (TEXT_SIZES.length - 1) }"
  >
    <!-- Fixed boxes: the glyphs grow with the text, the slider stays put. -->
    <span
      class="leading-none text-center flex-none w-7 text-12"
      aria-hidden="true"
      >Aa</span
    >
    <div class="flex flex-1 h-11 min-w-0 items-center relative">
      <!-- The line with a dot at each step, from the middle of the knob at
           one end to the other; filled up to the knob. -->
      <div
        class="rounded-0.5 bg-[linear-gradient(to_right,var(--link)_calc(var(--filled)*100%),var(--rail)_0)] flex h-1 items-center inset-x-3.5 top-1/2 justify-between absolute -mt-0.5"
        aria-hidden="true"
      >
        <i
          v-for="(size, i) in TEXT_SIZES"
          :key="size"
          class="rounded-full size-2 -mx-1"
          :class="
            i <= step
              ? 'bg-link'
              : 'bg-[color-mix(in_srgb,var(--text)_18%,var(--card))]'
          "
        />
      </div>
      <input
        class="m-0 appearance-none bg-transparent h-11 w-full cursor-pointer [touch-action:pan-y] relative focus-visible:outline-none"
        type="range"
        aria-label="字号"
        min="0"
        :max="TEXT_SIZES.length - 1"
        step="1"
        :value="step"
        :aria-valuetext="textScale(shownSize)"
        @pointerdown="press"
        @input="slide"
        @pointerup="release"
        @change="release"
        @pointercancel="cancel($event.target as HTMLInputElement)"
      />
    </div>
    <span
      class="leading-none text-center flex-none w-7 text-20"
      aria-hidden="true"
      >Aa</span
    >
  </div>
</template>

<!-- The slider's own parts are pseudo-elements, which utilities cannot reach. -->
<style scoped>
input::-webkit-slider-runnable-track {
  height: 2.75rem;
  background: none;
}
input::-moz-range-track {
  background: none;
}
input::-webkit-slider-thumb {
  width: 1.75rem;
  height: 1.75rem;
  margin-top: 0.5rem;
  border: none;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 0 0 0.5px rgba(0, 0, 0, 0.06),
    0 0.1875rem 0.5rem rgba(0, 0, 0, 0.18),
    0 0.0625rem 0.0625rem rgba(0, 0, 0, 0.12);
  appearance: none;
}
input::-moz-range-thumb {
  width: 1.75rem;
  height: 1.75rem;
  border: none;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 0 0 0.5px rgba(0, 0, 0, 0.06),
    0 0.1875rem 0.5rem rgba(0, 0, 0, 0.18),
    0 0.0625rem 0.0625rem rgba(0, 0, 0, 0.12);
}
/* The ring goes round the knob, not the whole width. */
input:focus-visible::-webkit-slider-thumb {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}
input:focus-visible::-moz-range-thumb {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}
</style>
