<script setup vapor lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { playLottie, type Animation } from '../../lottie-emoji'
import type { CustomEmoji } from '../../telegram'
// A Telegram custom emoji in a line of text: its saved image, its video
// looping silently, or its Lottie animation. Nothing loads before it nears
// the screen: the image lazily, a video or an animation once seen (the
// player itself only then, `lottie-emoji.ts`). An animation pauses off
// screen, and with reduced motion only its still shows. The size matches
// the text's emoji (RichText), so a line keeps its height.
const props = defineProps<{ emoji: CustomEmoji; alt: string }>()
const box = useTemplateRef<HTMLElement>('box')
const stage = useTemplateRef<HTMLElement>('stage')
const seen = ref(!props.emoji.video && !props.emoji.lottie)
/** The animation plays: its still makes way. */
const playing = ref(false)
const still =
  typeof matchMedia !== 'undefined' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches
let observer: IntersectionObserver | undefined
let animation: Animation | undefined
let gone = false

async function animate() {
  if (!stage.value || animation || still) return
  try {
    const played = await playLottie(stage.value, props.emoji.url)
    if (gone) {
      played.destroy()
      return
    }
    animation = played
    playing.value = true
  } catch {
    // Its still stays.
  }
}

onMounted(() => {
  if (seen.value || !box.value) return
  if (typeof IntersectionObserver === 'undefined') {
    seen.value = true
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      const visible = entries.some((entry) => entry.isIntersecting)
      if (props.emoji.lottie) {
        if (visible) {
          seen.value = true
          if (animation) animation.play()
          else void animate()
        } else animation?.pause()
        return
      }
      if (!visible) return
      seen.value = true
      observer?.disconnect()
    },
    { rootMargin: '200px' },
  )
  observer.observe(box.value)
})
onBeforeUnmount(() => {
  gone = true
  observer?.disconnect()
  animation?.destroy()
})
const SIZE =
  'custom-emoji inline-block size-[1.2em] align-[-0.2em] object-contain'
</script>

<template>
  <img
    v-if="!emoji.video && !emoji.lottie"
    :class="SIZE"
    :src="emoji.url"
    :alt="alt"
    loading="lazy"
    decoding="async"
    draggable="false"
  /><span
    v-else-if="emoji.lottie"
    ref="box"
    :class="SIZE"
    class="relative"
    role="img"
    :aria-label="alt"
    ><img
      v-if="emoji.poster && !playing"
      class="size-full block inset-0 absolute object-contain"
      :src="emoji.poster"
      alt=""
      loading="lazy"
      decoding="async"
      draggable="false" /><span
      v-else-if="!emoji.poster && !playing"
      class="text-[0.83em] leading-none"
      aria-hidden="true"
      >{{ alt }}</span
    ><span
      ref="stage"
      class="size-full block inset-0 absolute"
      aria-hidden="true" /></span
  ><span v-else ref="box" :class="SIZE" role="img" :aria-label="alt"
    ><video
      v-if="seen"
      class="size-full block object-contain"
      :src="emoji.url"
      autoplay
      loop
      muted
      playsinline
      disablepictureinpicture
      aria-hidden="true"
  /></span>
</template>
