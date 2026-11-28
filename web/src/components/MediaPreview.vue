<script setup vapor lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useTemplateRef,
} from 'vue'
import { imageSource, mediaKind, posterSource } from '../platform-media'
import LoadingImage from './ui/LoadingImage.vue'
import type { Asset } from '../api'
const props = withDefaults(
  defineProps<{
    asset: Asset
    alt?: string
    fit?: 'cover' | 'contain'
    /** Load at once, as the post being read does. */
    eager?: boolean
    /** Show the small derived image where one exists, as lists do. */
    thumbnail?: boolean
  }>(),
  { fit: 'cover' },
)
const kind = computed(() => mediaKind(props.asset))
// The platform's copy first, a size for the slot, then ours.
const image = computed(() =>
  kind.value === 'video'
    ? posterSource(props.asset)
    : imageSource(props.asset, props.thumbnail ? 'thumb' : 'detail'),
)
const root = useTemplateRef<HTMLElement>('root')
// Media shares the visitor's bandwidth with API requests, so it starts only
// close to the viewport. Native lazy loading begins far earlier.
const near = shallowRef(
  props.eager || typeof IntersectionObserver === 'undefined',
)
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (near.value || !root.value) return
  observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      near.value = true
      observer?.disconnect()
    },
    { rootMargin: '200px' },
  )
  observer.observe(root.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <span ref="root" class="media-preview" :style="{ '--media-fit': fit }">
    <span v-if="!near" class="pending" aria-hidden="true" />
    <!-- A video is never fetched for a preview: each one would pull the whole
         file from storage. Its poster stands for it, or a plain box until the
         viewer, which plays it, is opened. -->
    <LoadingImage
      v-else-if="kind && image.src"
      :src="image.src"
      :fallback="image.fallback"
      :alt="alt || ''"
    />
    <span v-else-if="kind === 'video'" class="pending" aria-hidden="true" />
  </span>
</template>

<style scoped>
.media-preview {
  display: block;
  width: 100%;
  height: var(--media-height, 100%);
  overflow: hidden;
  border-radius: inherit;
}
.media-preview :deep(.image-shell) {
  display: block;
  width: 100%;
  height: var(--media-height, 100%);
  min-height: 0;
  object-fit: var(--media-fit);
}
.pending {
  display: block;
  height: var(--media-height, 100%);
  background: var(--fill);
}
.media-preview :deep(img) {
  height: var(--media-height, 100%);
  object-fit: var(--media-fit);
}
</style>
