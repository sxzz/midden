<script setup vapor lang="ts">
import { shallowRef, watch } from 'vue'
import { useRetry } from '../../composables/useRetry'
const props = withDefaults(
  defineProps<{
    src: string
    alt: string
    loading?: 'lazy' | 'eager'
    /** Shown instead when `src` fails: the platform's copy of our image. */
    fallback?: string
  }>(),
  { loading: 'lazy' },
)
const state = shallowRef<'loading' | 'ready' | 'error'>('loading')
const shown = shallowRef(props.src)
/** Each new try is a new element, which the browser asks again. */
const attempt = shallowRef(0)
watch(
  () => [props.src, props.fallback],
  () => {
    state.value = 'loading'
    shown.value = props.src
  },
)
function failed() {
  if (props.fallback && shown.value !== props.fallback)
    shown.value = props.fallback
  else state.value = 'error'
}
// Not loaded (offline, say): load again when it may work now, from our copy
// first again.
useRetry(
  () => state.value === 'error',
  () => {
    state.value = 'loading'
    shown.value = props.src
    attempt.value++
  },
)
</script>

<template>
  <span
    class="image-shell"
    :class="{ skeleton: state === 'loading' }"
    :aria-busy="state === 'loading'"
  >
    <img
      :key="`${shown}#${attempt}`"
      :src="shown"
      :alt="alt"
      :loading="loading"
      referrerpolicy="no-referrer"
      :fetchpriority="loading === 'lazy' ? 'low' : undefined"
      decoding="async"
      :class="{ pending: state !== 'ready' }"
      @load="state = 'ready'"
      @error="failed"
    />
    <span v-if="state === 'error'" class="image-error" role="status"
      >图片加载失败</span
    >
  </span>
</template>

<style scoped>
.image-shell {
  position: relative;
  display: block;
  overflow: hidden;
  border-radius: inherit;
  background: var(--fill);
}
.image-shell img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: inherit;
  border-radius: inherit;
}
.image-shell {
  min-height: 80px;
}
.image-shell img.pending {
  opacity: 0;
}
.image-error {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 8px;
  font-size: 12px;
  color: var(--subtle);
}
</style>
