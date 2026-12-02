<script setup vapor lang="ts">
import { computed } from 'vue'
import {
  articleCover,
  articleOf,
  articlePreview,
  markedParts,
} from '../article'
import { collectionRoute } from '../share'
import MediaPreview from './MediaPreview.vue'
import AppLink from './ui/AppLink.vue'
import RichText from './ui/RichText.vue'
import type { Collection } from '../api'
// A list row's X Article: its cover, title and first two lines, leading to
// the post's page where it is read in full. A search's terms are marked,
// and a match further into the text moves the two lines to it.
const props = defineProps<{
  collection: Collection
  showSensitive?: boolean
  highlight?: string[]
  lang?: string
}>()
const article = computed(() => articleOf(props.collection))
const cover = computed(() => articleCover(props.collection))
const veiled = computed(() => !!cover.value?.sensitive && !props.showSensitive)
const title = computed(() =>
  markedParts(article.value?.title ?? '', props.highlight),
)
const preview = computed(() =>
  article.value ? articlePreview(article.value, props.highlight) : [],
)
</script>

<template>
  <AppLink
    v-if="article"
    :to="collectionRoute(collection.id)"
    class="article-card text-inherit mt-2 border border-separator rounded-3.5 border-solid pressable no-underline max-w-120 block overflow-hidden focus-visible:outline-offset-2"
    draggable="false"
    :lang="lang"
  >
    <span
      v-if="cover"
      class="article-cover bg-fill aspect-[5/2] block overflow-hidden"
    >
      <MediaPreview
        :asset="cover"
        thumbnail
        :class="veiled && 'blur-[1.125rem] scale-112'"
      />
    </span>
    <span class="px-3 py-2.5 block">
      <span
        class="article-title leading-[1.35] font-semibold [overflow-wrap:anywhere] line-clamp-2 text-15"
        ><RichText :parts="title"
      /></span>
      <span
        v-if="preview.length"
        class="article-preview text-subtle leading-[1.45] mt-0.5 [overflow-wrap:anywhere] line-clamp-2 text-14"
        ><RichText :parts="preview"
      /></span>
    </span>
  </AppLink>
</template>

<style scoped>
.article-card :deep(mark) {
  border-radius: 0.1875rem;
  background: color-mix(in srgb, var(--link) 22%, transparent);
  color: inherit;
}
</style>
