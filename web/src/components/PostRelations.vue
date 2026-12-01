<script setup vapor lang="ts">
import { computed } from 'vue'
import { relationCards } from '../post-relations'
import MediaThumbs from './MediaThumbs.vue'
import LockIcon from './ui/LockIcon.vue'
import RichText from './ui/RichText.vue'
import TimeText from './ui/TimeText.vue'
import type { Collection } from '../api'

const props = defineProps<{
  collection: Collection
  /** A list row: what the post quotes or reposts, under a context line. */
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
}>()
const relations = computed(() => {
  const cards = relationCards(props.collection, {
    compact: props.compact,
    captured: props.captured,
  }).filter((card) => card.outgoing !== !!props.incoming)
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
/**
 * In a list row, consecutive cards of one kind share a single context line
 * above them. On the post's page the cards stand without one, as on X: the
 * embedded card is what the post quotes, and the list of quotes and reposts
 * is headed by its counts.
 */
const groups = computed(() => {
  const result: {
    key: string
    icon: string
    label: string
    items: (typeof relations.value)[number][]
  }[] = []
  for (const card of relations.value) {
    const last = result.at(-1)
    if (last && (!props.compact || last.label === card.label))
      last.items.push(card)
    else
      result.push({
        key: card.key,
        icon: card.icon,
        label: card.label,
        items: [card],
      })
  }
  return result
})
</script>

<template>
  <div
    v-if="relations.length"
    class="relations"
    :class="{ compact, incoming }"
    :aria-label="incoming ? undefined : '帖子关联'"
  >
    <section v-for="group in groups" :key="group.key" class="group">
      <!-- Plain text: the card below stays the only link. -->
      <p v-if="compact" class="context">
        <span class="icon" aria-hidden="true">{{ group.icon }}</span>
        <span>{{ group.label }}</span>
      </p>
      <div v-for="relation in group.items" :key="relation.key" class="quote">
        <!-- The author stands beside the post link, never inside it, so a saved
             profile stays a link of its own. -->
        <div v-if="relation.author || relation.published" class="head">
          <component
            :is="relation.author?.href ? 'a' : 'span'"
            v-if="relation.author"
            class="relation-author"
            :class="{ saved: !!relation.author.href }"
            :href="relation.author.href"
          >
            <img
              v-if="relation.author.avatar"
              class="avatar"
              :src="relation.author.avatar"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
            />
            <span
              v-if="relation.author.name"
              class="author-name"
              :lang="relation.author.lang"
              >{{ relation.author.name }}</span><LockIcon
              v-if="relation.author.protected"
              class="lock"
            />
            <span v-if="relation.author.handle" class="author-handle"
              >@{{ relation.author.handle }}</span
            >
          </component>
          <span v-if="relation.published" class="published"
            ><TimeText :at="relation.published"
          /></span>
        </div>
        <!-- The card is this link (.relation::after); its author, the links
             in its text and its media sit above it. The text stays outside
             the link, since a link cannot hold the text's own links. -->
        <a
          class="relation"
          :class="{ cover: !relation.account }"
          :href="relation.href"
          :target="relation.external ? '_blank' : undefined"
          :rel="relation.external ? 'noopener noreferrer' : undefined"
          :aria-labelledby="
            relation.account ? undefined : `${uid}-${relation.key}`
          "
        >
          <!-- The account reads like a quoted post's author row. -->
          <span v-if="relation.account" class="account">
            <img
              v-if="relation.account.avatar"
              class="avatar"
              :src="relation.account.avatar"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
            />
            <span
              v-if="relation.account.name"
              class="author-name"
              :lang="relation.account.lang"
              >{{ relation.account.name }}</span><LockIcon
              v-if="relation.account.protected"
              class="lock"
            />
            <span v-if="relation.account.handle" class="author-handle"
              >@{{ relation.account.handle }}</span
            >
          </span>
        </a>
        <span
          v-if="!relation.account"
          :id="`${uid}-${relation.key}`"
          class="text"
          :lang="relation.lang"
          ><RichText :parts="relation.parts"
        /></span>
        <MediaThumbs
          v-if="relation.assets.length"
          :assets="relation.assets"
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
      </div>
    </section>
  </div>
</template>

<style scoped>
.relations {
  display: grid;
  gap: 10px;
  margin-top: 14px;
}
/* A bordered card separates the referenced post from the surrounding text. */
.quote {
  position: relative;
  display: grid;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--separator);
  border-radius: 14px;
  /* A shade off the post's own card, light or dark, so it reads as inset. */
  background: color-mix(in srgb, var(--text) 4%, var(--card));
}
/* Author first, the way the quoted post itself would be read. */
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.relation {
  display: grid;
  gap: 2px;
  color: inherit;
  text-decoration: none;
}
/* The whole card opens the post or account it shows. */
.relation.cover {
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.relation:not(.cover)::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
a.relation-author,
.text :deep(.rich-link),
.quote :deep(.thumbs-group) {
  position: relative;
  z-index: 1;
}
/* The posts and accounts quoting or reposting it: rows of the section
   under the post, parted by the inset hairline of grouped lists, rather
   than cards inside a card. */
.relations.incoming {
  gap: 0;
  margin-top: 0;
}
.incoming .group {
  gap: 0;
}
.incoming .quote {
  padding: 12px var(--inset);
  border: 0;
  border-radius: 0;
  background: none;
}
.incoming .quote + .quote::before {
  content: '';
  position: absolute;
  inset: 0 0 auto var(--inset);
  height: 1px;
  background: var(--separator);
}
.incoming .quote:has(> .relation:active) {
  background: var(--fill);
}
.incoming .relation.cover:focus-visible {
  border-radius: var(--radius);
}
/* Like X's "reposted" header: small, subtle, outside the card. */
.group {
  display: grid;
  gap: 6px;
}
.context {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding-left: 2px;
  color: var(--subtle);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}
.icon {
  font-weight: 400;
}
.text {
  text-wrap: pretty;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  font-size: 15px;
  line-height: 1.5;
}
.relation-author,
.account {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: inherit;
  font-size: 13px;
  text-decoration: none;
  overflow-wrap: anywhere;
}
.avatar {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  object-fit: cover;
  background: var(--fill);
}
.author-name {
  font-weight: 600;
}
/* Tucked against the name the way X shows a protected account. */
.lock {
  flex-shrink: 0;
  margin-left: -2px;
  font-size: 13px;
}
.author-handle,
.published {
  color: var(--subtle);
  font-size: 13px;
}
.relation-author.saved .author-name {
  color: var(--link);
}
/* Only separate the date once there is an identity in front of it. */
.relation-author + .published::before {
  content: '· ';
}
.compact {
  margin-top: 8px;
}
.compact .quote {
  padding-left: 8px;
}
.compact .avatar {
  width: 16px;
  height: 16px;
}
.compact .relation-author,
.compact .author-handle,
.compact .published {
  font-size: 12px;
}
.compact .group {
  gap: 4px;
}
.compact .context {
  font-size: 12px;
}
/* In a list row a referenced post stays secondary to the row's own text. */
.compact .text {
  -webkit-line-clamp: 2;
  font-size: 13px;
  color: var(--subtle);
}
.quote:has(> .relation:active) {
  background: var(--fill);
}
a.relation-author:active {
  opacity: 0.6;
}
.relation:focus-visible,
a.relation-author:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
  border-radius: 4px;
}
.relation.cover:focus-visible {
  outline-offset: -2px;
  border-radius: inherit;
}
</style>
