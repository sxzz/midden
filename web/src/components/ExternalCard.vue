<script setup vapor lang="ts">
import { computed } from 'vue'
import { previewURL, type Collection } from '../api'
import { externalEmbed, openOutside } from '../external-media'
import LoadingImage from './ui/LoadingImage.vue'
const props = defineProps<{
  collection: Collection
  /** A list row: a small thumbnail beside the source's name. */
  compact?: boolean
  showSensitive?: boolean
}>()
const embed = computed(() => externalEmbed(props.collection))
const thumbnail = computed(() => embed.value?.thumbnail)
const veiled = computed(
  () => !!thumbnail.value?.sensitive && !props.showSensitive,
)
const PLAY =
  'play pointer-events-none absolute left-1/2 top-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white'
</script>

<template>
  <!-- Another site's page, in a new tab or, in the Mini App, the
       device's browser; no player of theirs is loaded here. -->
  <a
    v-if="embed"
    class="external-media text-inherit border border-separator rounded-3.5 border-solid pressable no-underline flex overflow-hidden focus-visible:outline-offset-2"
    :class="
      compact ? 'mt-2 max-w-90 items-center gap-3' : 'mt-3 max-w-120 flex-col'
    "
    :href="embed.href"
    target="_blank"
    rel="noopener noreferrer"
    :aria-label="`在${embed.source}打开`"
    @click="openOutside($event, embed.href)"
  >
    <!-- Thumbnails are video stills, 16:9; YouTube's smaller fallbacks are
         4:3 with bars, which the frame crops away. -->
    <span
      class="thumb bg-fill shrink-0 aspect-video block relative overflow-hidden"
      :class="compact ? 'w-28' : 'w-full'"
    >
      <LoadingImage
        v-if="thumbnail"
        class="size-full object-cover !min-h-0"
        :class="veiled && 'blur-[1.125rem] scale-112'"
        :src="previewURL(thumbnail)"
        alt=""
      />
      <span :class="[PLAY, compact ? 'size-8' : 'size-12']" aria-hidden="true"
        ><span
          class="i-midden-play-filled"
          :class="compact ? 'size-4.5' : 'size-6.5'"
      /></span>
    </span>
    <span
      class="source flex gap-1.5 min-w-0 items-center"
      :class="compact ? 'pr-3 text-14' : 'px-3 py-2.5 text-15'"
    >
      <span class="font-semibold min-w-0 truncate">{{ embed.source }}</span>
      <span
        class="i-lucide-external-link text-subtle shrink-0 size-3.5"
        aria-hidden="true"
      />
    </span>
  </a>
</template>
