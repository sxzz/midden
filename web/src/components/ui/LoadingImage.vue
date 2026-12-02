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
  <!-- The same fill whether or not it shimmers: `!` over `.skeleton`'s own
       background, which the scoped rule used to outrank. -->
  <span
    class="image-shell rounded-[inherit] min-h-20 block relative overflow-hidden !bg-fill"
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
      class="rounded-[inherit] size-full block [object-fit:inherit]"
      :class="{ 'opacity-0': state !== 'ready' }"
      @load="state = 'ready'"
      @error="failed"
    />
    <span
      v-if="state === 'error'"
      class="text-subtle p-2 grid inset-0 place-items-center absolute text-12"
      role="status"
      >图片加载失败</span
    >
  </span>
</template>
