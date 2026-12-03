<script setup vapor lang="ts">
import { galleryAssets } from '../telegram'
import MediaThumbs from './MediaThumbs.vue'
import PostPoll from './PostPoll.vue'
import QuoteNest from './QuoteNest.vue'
import LockIcon from './ui/LockIcon.vue'
import PlatformIcon from './ui/PlatformIcon.vue'
import RichText from './ui/RichText.vue'
import TimeText from './ui/TimeText.vue'
import UnavailableMedia from './UnavailableMedia.vue'
import type { Collection } from '../api'
import type { RelationCard } from '../post-relations'

// Inside a quote card, what its post quotes in turn, as on X: a smaller
// card of the same kind, holding the next one down (`relationCards` stops
// the chain at its depth and at any post that comes round again). Below
// the deepest, a link to the deepest card's own post, where the rest shows.
const props = defineProps<{
  /** The card whose post's own quote this draws. */
  card: RelationCard
  collection: Collection
  /** In a list row, where the cards are smaller. */
  compact?: boolean
  showSensitive?: boolean
}>()
const MORE = { quoted: '查看引用的动态', replied: '查看回复的动态' } as const
const uid = `nested-${Math.random().toString(36).slice(2, 8)}`
const META = ['text-subtle', props.compact ? 'text-11' : 'text-12']
</script>

<template>
  <a
    v-if="card.more"
    class="quote-more text-link mt-1 no-underline w-fit relative z-1 focus-visible:rounded-sm hover:underline"
    :class="compact ? 'text-12' : 'text-13'"
    :href="card.href"
    :target="card.external ? '_blank' : undefined"
    :rel="card.external ? 'noopener noreferrer' : undefined"
    >{{ MORE[card.more] }}</a
  >
  <div
    v-else-if="card.nested"
    class="nested-quote mt-1 border border-separator rounded-3 border-solid gap-0.5 grid relative z-1 active:bg-fill"
    :class="compact ? 'px-2 py-2' : 'px-2.5 py-2.5'"
  >
    <div
      v-if="card.nested.author || card.nested.published"
      class="flex flex-wrap gap-1 min-w-0 items-center"
    >
      <component
        :is="card.nested.author?.href ? 'a' : 'span'"
        v-if="card.nested.author"
        class="relation-author text-inherit no-underline inline-flex gap-1 min-w-0 [overflow-wrap:anywhere] items-center"
        :class="[
          compact ? 'text-11' : 'text-12',
          card.nested.author.href &&
            'saved relative z-1 active:opacity-60 focus-visible:rounded-sm',
        ]"
        :href="card.nested.author.href"
      >
        <img
          v-if="card.nested.author.avatar"
          class="avatar rounded-full bg-fill shrink-0 size-3.5 object-cover"
          :src="card.nested.author.avatar"
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
        />
        <span
          v-if="card.nested.author.name"
          class="author-name font-semibold"
          :class="card.nested.author.href && 'text-link'"
          :lang="card.nested.author.lang"
          >{{ card.nested.author.name }}</span><LockIcon
          v-if="card.nested.author.protected"
          class="lock shrink-0 -ml-0.5"
        /><PlatformIcon
          v-if="!card.nested.author.handle"
          :type="card.nested.author.platform"
          class="shrink-0"
          :class="META"
        />
        <span
          v-if="card.nested.author.handle"
          class="author-handle"
          :class="META"
          >@{{ card.nested.author.handle
          }}<PlatformIcon
            :type="card.nested.author.platform"
            class="ml-[0.25em]"
        /></span>
      </component>
      <span
        v-if="card.nested.published"
        class="published"
        :class="[META, card.nested.author && `before:content-['·_']`]"
        ><TimeText :at="card.nested.published"
      /></span>
    </div>
    <!-- The card is this link; its author, its text's links, its media and
         the card nested in it sit above it, as in the card it is in. -->
    <a
      class="relation rounded-[inherit] inset-0 absolute focus-visible:(outline-offset--2 rounded-[inherit])"
      :href="card.nested.href"
      :target="card.nested.external ? '_blank' : undefined"
      :rel="card.nested.external ? 'noopener noreferrer' : undefined"
      :aria-labelledby="card.nested.text ? `${uid}-text` : undefined"
      :aria-label="card.nested.text ? undefined : card.nested.poll?.question"
    />
    <span
      v-if="card.nested.text"
      :id="`${uid}-text`"
      class="nested-text whitespace-pre-wrap [overflow-wrap:anywhere] [text-wrap:pretty]"
      :class="
        compact ? 'line-clamp-2 text-12 text-subtle' : 'line-clamp-3 text-14'
      "
      :lang="card.nested.lang"
      ><RichText :parts="card.nested.parts"
    /></span>
    <MediaThumbs
      v-if="galleryAssets(card.nested.assets).length"
      size="small"
      desktop-size="small"
      :assets="galleryAssets(card.nested.assets)"
      :collection="{
        ...collection,
        graph: undefined,
        id: card.nested.collectionId || collection.id,
        text: card.nested.text,
        author_name:
          card.nested.author?.name || card.nested.author?.handle || '',
        assets: card.nested.assets,
      }"
      :show-sensitive="showSensitive"
      :collection-id="card.nested.collectionId"
    />
    <UnavailableMedia :assets="card.nested.assets" />
    <PostPoll
      v-if="card.nested.poll"
      :poll="card.nested.poll"
      class="pointer-events-none"
      compact
    />
    <QuoteNest
      :card="card.nested"
      :collection="collection"
      :compact="compact"
      :show-sensitive="showSensitive"
    />
  </div>
</template>

<style scoped>
/* What a component rendered inside says by its own classes. */
.nested-text :deep(.rich-link),
.nested-quote :deep(.thumbs-group) {
  position: relative;
  z-index: 1;
}
</style>
