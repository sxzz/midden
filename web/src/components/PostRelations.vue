<script setup vapor lang="ts">
import { computed } from 'vue'
import { relationCards } from '../post-relations'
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

const props = defineProps<{
  collection: Collection
  /** A list row: what the post quotes or reposts, smaller. */
  compact?: boolean
  /**
   * The posts and accounts that quote or repost it, as a list of their own
   * (the post's page heads it with their counts); otherwise what the post
   * itself quotes or reposts, embedded under its body as on X.
   */
  incoming?: boolean
  showSensitive?: boolean
  /** Show authors as the capture recorded them. */
  captured?: boolean
  /** Only the post the article embeds by this id, where the article shows it. */
  embedded?: string
  /**
   * Only the post a Telegram post replies to, above its text; the other
   * cards leave it out.
   */
  replied?: boolean
}>()
const relations = computed(() => {
  const cards = relationCards(props.collection, {
    compact: props.compact,
    captured: props.captured,
    embedded: props.embedded,
  }).filter(
    (card) =>
      card.outgoing !== !!props.incoming &&
      // The author's thread is drawn as posts around this one
      // (PostThread), not as cards.
      card.type !== 'thread' &&
      (card.type === 'replied') === !!props.replied,
  )
  // Quotes first, then reposts, each in the order found.
  return props.incoming
    ? [
        ...cards.filter((card) => card.type === 'quoted'),
        ...cards.filter((card) => card.type !== 'quoted'),
      ]
    : cards
})
// Ties each card's link to its text (aria-labelledby).
const uid = `relation-${Math.random().toString(36).slice(2, 8)}`
// The classes of the card's parts, which differ for a list row (compact)
// and for the list of what quotes the post (incoming).
const rootClass = computed(() =>
  props.incoming || props.embedded !== undefined
    ? 'gap-0 mt-0'
    : props.replied
      ? // Above the text: a row's comes first in its content.
        props.compact
        ? 'gap-2.5 mb-2'
        : 'gap-2.5 mt-3'
      : props.compact
        ? 'gap-2.5 mt-2'
        : 'gap-2.5 mt-3.5',
)
// A bordered card separates the referenced post from the surrounding text; as
// incoming it is a row of the section under the post, parted by the inset
// hairline of grouped lists, rather than a card inside a card.
const quoteClass = computed(() =>
  props.incoming
    ? [
        'pressable [&+&]:before:(content-empty absolute left-inset right-0 top-0 h-px bg-separator)',
        props.compact ? 'py-3 pr-inset pl-2' : 'px-inset py-3',
      ]
    : [
        // A shade off the post's own card, light or dark, so it reads as inset.
        'rounded-3.5 border border-solid border-separator bg-[color-mix(in_srgb,var(--text)_4%,var(--card))] active:bg-fill',
        props.compact ? 'py-3 pr-3 pl-2' : 'p-3',
      ],
)
const AUTHOR =
  'inline-flex min-w-0 items-center gap-1.25 text-13 text-inherit no-underline [overflow-wrap:anywhere]'
const authorClass = computed(() => [AUTHOR, props.compact && '!text-12'])
const AVATAR = computed(() => [
  'avatar shrink-0 rounded-full bg-fill object-cover',
  props.compact ? 'size-4' : 'size-5',
])
// Only separate the date once there is an identity in front of it.
const DOT = "before:content-['·_']"
const META = computed(() => [
  'text-subtle',
  props.compact ? 'text-12' : 'text-13',
])
// No card says what it is, as on X: under a post's body (or a row's text) it
// is what the post quotes, and the post's page heads the list of quotes and
// reposts with their counts.
</script>

<template>
  <div
    v-if="relations.length"
    class="relations grid"
    :class="[rootClass, { compact, incoming }]"
    :aria-label="incoming ? undefined : replied ? '回复的动态' : '动态关联'"
  >
    <div
      v-for="relation in relations"
      :key="relation.key"
      class="quote gap-1 grid relative"
      :class="quoteClass"
    >
      <!-- The author stands beside the post link, never inside it, so a saved
             profile stays a link of its own. -->
      <div
        v-if="relation.author || relation.published"
        class="flex flex-wrap gap-1.5 min-w-0 items-center"
      >
        <component
          :is="relation.author?.href ? 'a' : 'span'"
          v-if="relation.author"
          class="relation-author"
          :class="[
            authorClass,
            relation.author.href &&
              'saved relative z-1 active:opacity-60 focus-visible:rounded-sm',
          ]"
          :href="relation.author.href"
        >
          <img
            v-if="relation.author.avatar"
            :class="AVATAR"
            :src="relation.author.avatar"
            alt=""
            loading="lazy"
            referrerpolicy="no-referrer"
          />
          <span
            v-if="relation.author.name"
            class="author-name font-semibold"
            :class="relation.author.href && 'text-link'"
            :lang="relation.author.lang"
            >{{ relation.author.name }}</span><LockIcon
            v-if="relation.author.protected"
            class="lock shrink-0 text-13 -ml-0.5"
          /><PlatformIcon
            v-if="!relation.author.handle"
            :type="relation.author.platform"
            class="shrink-0"
            :class="META"
          />
          <span
            v-if="relation.author.handle"
            class="author-handle"
            :class="META"
            >@{{ relation.author.handle
            }}<PlatformIcon
              :type="relation.author.platform"
              class="ml-[0.25em]"
          /></span>
        </component>
        <span
          v-if="relation.published"
          class="published"
          :class="[META, relation.author && DOT]"
          ><TimeText :at="relation.published"
        /></span>
      </div>
      <!-- The card is this link (.relation::after); its author, the links
             in its text and its media sit above it. The text stays outside
             the link, since a link cannot hold the text's own links. -->
      <a
        class="relation text-inherit no-underline gap-0.5 grid"
        :class="
          relation.account
            ? 'focus-visible:rounded-sm after:(content-empty absolute inset-0 rounded-[inherit])'
            : [
                'absolute inset-0 rounded-[inherit] focus-visible:(outline-offset--2 rounded-[inherit])',
                incoming && 'focus-visible:rounded',
              ]
        "
        :href="relation.href"
        :target="relation.external ? '_blank' : undefined"
        :rel="relation.external ? 'noopener noreferrer' : undefined"
        :aria-labelledby="
          relation.account || !relation.text
            ? undefined
            : `${uid}-${relation.key}`
        "
        :aria-label="relation.text ? undefined : relation.poll?.question"
      >
        <!-- The account reads like a quoted post's author row. -->
        <span v-if="relation.account" class="account" :class="AUTHOR">
          <img
            v-if="relation.account.avatar"
            :class="AVATAR"
            :src="relation.account.avatar"
            alt=""
            loading="lazy"
            referrerpolicy="no-referrer"
          />
          <span
            v-if="relation.account.name"
            class="author-name font-semibold"
            :lang="relation.account.lang"
            >{{ relation.account.name }}</span><LockIcon
            v-if="relation.account.protected"
            class="lock shrink-0 text-13 -ml-0.5"
          /><PlatformIcon
            v-if="!relation.account.handle"
            :type="relation.account.platform"
            class="shrink-0"
            :class="META"
          />
          <span
            v-if="relation.account.handle"
            class="author-handle"
            :class="META"
            >@{{ relation.account.handle
            }}<PlatformIcon
              :type="relation.account.platform"
              class="ml-[0.25em]"
          /></span>
        </span>
      </a>
      <span
        v-if="!relation.account && relation.text"
        :id="`${uid}-${relation.key}`"
        class="text whitespace-pre-wrap [overflow-wrap:anywhere] [text-wrap:pretty]"
        :class="
          compact ? 'line-clamp-2 text-13 text-subtle' : 'line-clamp-4 text-15'
        "
        :lang="relation.lang"
        ><RichText :parts="relation.parts"
      /></span>
      <MediaThumbs
        v-if="galleryAssets(relation.assets).length"
        :assets="galleryAssets(relation.assets)"
        :collection="{
          ...collection,
          graph: undefined,
          id: relation.collectionId || collection.id,
          text: relation.text,
          author_name: relation.author?.name || relation.author?.handle || '',
          assets: relation.assets,
        }"
        :show-sensitive="showSensitive"
        :collection-id="relation.collectionId"
      />
      <UnavailableMedia :assets="relation.assets" />
      <!-- Clicks go through to the card's link: there is nothing to press. -->
      <PostPoll
        v-if="relation.poll"
        :poll="relation.poll"
        class="pointer-events-none"
        compact
      />
      <QuoteNest
        v-if="relation.nested || relation.more"
        :card="relation"
        :collection="collection"
        :compact="compact"
        :show-sensitive="showSensitive"
      />
    </div>
  </div>
</template>

<style scoped>
/* What a component rendered inside says by its own classes. */
.text :deep(.rich-link),
.quote :deep(.thumbs-group) {
  position: relative;
  z-index: 1;
}
</style>
