<script setup vapor lang="ts">
import { computed } from 'vue'
import { haptic } from '../haptics'
import { TEXT_SIZES, textScale, textSize } from '../text-size'
// Text size, as Elk and iOS have it: a slider of steps between a small and a
// large Aa, a dot at each step, the line and the dots up to the chosen one
// in the accent colour, the page's text following while it moves.
const step = computed(() =>
  (TEXT_SIZES as readonly number[]).indexOf(textSize.value),
)
function slide(event: Event) {
  const size = TEXT_SIZES[Number((event.target as HTMLInputElement).value)]
  if (size === undefined || size === textSize.value) return
  textSize.value = size
  haptic('selection')
}
</script>

<template>
  <div
    class="text-size"
    :style="{ '--filled': step / (TEXT_SIZES.length - 1) }"
  >
    <span class="glyph small" aria-hidden="true">Aa</span>
    <div class="track">
      <div class="rail" aria-hidden="true">
        <i
          v-for="(size, i) in TEXT_SIZES"
          :key="size"
          :class="{ on: i <= step }"
        />
      </div>
      <input
        type="range"
        aria-label="字号"
        min="0"
        :max="TEXT_SIZES.length - 1"
        step="1"
        :value="step"
        :aria-valuetext="textScale(textSize)"
        @input="slide"
      />
    </div>
    <span class="glyph large" aria-hidden="true">Aa</span>
  </div>
</template>

<style scoped>
.text-size {
  --rail: color-mix(in srgb, var(--text) 18%, transparent);
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  padding: 0 var(--inset);
  color: var(--subtle);
}
/* Fixed boxes: the glyphs grow with the text, the slider stays put. */
.glyph {
  flex: none;
  width: 28px;
  line-height: 1;
  text-align: center;
}
.small {
  font-size: 12px;
}
.large {
  font-size: 20px;
}
.track {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  height: 44px;
}
/* The line with a dot at each step, from the middle of the knob at one end
   to the other; filled up to the knob. */
.rail {
  position: absolute;
  inset: 50% 14px auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
  height: 4px;
  margin-top: -2px;
  border-radius: 2px;
  background: linear-gradient(
    to right,
    var(--link) calc(var(--filled) * 100%),
    var(--rail) 0
  );
}
.rail i {
  width: 8px;
  height: 8px;
  margin: 0 -4px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--text) 18%, var(--card));
}
.rail i.on {
  background: var(--link);
}
input {
  position: relative;
  width: 100%;
  height: 44px;
  margin: 0;
  background: none;
  appearance: none;
  cursor: pointer;
}
input::-webkit-slider-runnable-track {
  height: 44px;
  background: none;
}
input::-moz-range-track {
  background: none;
}
input::-webkit-slider-thumb {
  width: 28px;
  height: 28px;
  margin-top: 8px;
  border: none;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 0 0 0.5px rgba(0, 0, 0, 0.06),
    0 3px 8px rgba(0, 0, 0, 0.18),
    0 1px 1px rgba(0, 0, 0, 0.12);
  appearance: none;
}
input::-moz-range-thumb {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 0 0 0.5px rgba(0, 0, 0, 0.06),
    0 3px 8px rgba(0, 0, 0, 0.18),
    0 1px 1px rgba(0, 0, 0, 0.12);
}
/* The ring goes round the knob, not the whole width. */
input:focus-visible {
  outline: none;
}
input:focus-visible::-webkit-slider-thumb {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}
input:focus-visible::-moz-range-thumb {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}
</style>
