<script setup vapor lang="ts">
import { computed } from 'vue'
import {
  authoredBy,
  authorIdentity,
  isPostEntity,
  isProfileEntity,
  type RelationAuthor,
} from '../relations'
import { richContext, richText, type RichPart } from '../rich-text'
import { collectionHref } from '../share'
import MediaThumbs from './MediaThumbs.vue'
import LockIcon from './ui/LockIcon.vue'
import RichText from './ui/RichText.vue'
import TimeText from './ui/TimeText.vue'
import type { Asset, Collection } from '../api'

const INSTAGRAM_SHORTCODE = /^[\w-]{1,20}$/
const INSTAGRAM_HANDLE = /^\w[\w.]{0,29}$/
const NUMERIC_ID = /^\d+$/
const X_HANDLE = /^\w{1,15}$/
/** One account seen twice: the first sighting wins, the second fills gaps. */
function fillAccount(first?: RelationAuthor, second?: RelationAuthor) {
  if (!first || !second) return first ?? second
  return {
    name: first.name ?? second.name,
    handle: first.handle ?? second.handle,
    avatar: first.avatar ?? second.avatar,
    href: first.href ?? second.href,
    protected: first.protected || second.protected,
    lang: first.lang ?? second.lang,
  }
}
const props = defineProps<{
  collection: Collection
  compact?: boolean
  showSensitive?: boolean
  /** Show authors as the capture recorded them. */
  captured?: boolean
}>()
const relations = computed(() => {
  const graph = props.collection.graph
  if (!graph) return []
  const root = graph.entities.find((entity) => entity.key === graph.root)
  if (!isPostEntity(root)) return []
  const candidates = graph.relations.flatMap((relation) => {
    if (relation.type !== 'quoted' && relation.type !== 'reposted') return []
    const outgoing = relation.source === graph.root
    if (!outgoing && (props.compact || relation.target !== graph.root))
      return []
    const entity = graph.entities.find(
      (item) => item.key === (outgoing ? relation.target : relation.source),
    )
    // A quoted or reposted post carries its own author inside the graph.
    return entity
      ? [
          {
            type: relation.type,
            entity,
            outgoing,
            author: authorIdentity(
              authoredBy(graph, entity.key),
              props.captured,
            ),
          },
        ]
      : []
  })
  candidates.push(
    ...(props.compact ? [] : (props.collection.incoming_relations ?? [])).map(
      (relation) => ({
        ...relation,
        outgoing: false,
        // The live relation is the only place an incoming author is recorded.
        author: authorIdentity(relation.author, props.captured),
      }),
    ),
  )
  const cards = new Map<
    string,
    {
      key: string
      outgoing: boolean
      assets: Asset[]
      collectionId?: string
      icon: string
      label: string
      text: string
      /** A post's text with its links. */
      parts: RichPart[]
      /** The text's language, when it is the saved post's own. */
      lang?: string
      href: string
      external: boolean
      author?: RelationAuthor
      /** A profile card's own account, shown inside its link. */
      account?: RelationAuthor
      published: string
    }
  >()
  for (const { type, entity, outgoing, author } of candidates) {
    const postLink = isPostEntity(entity)
    if (type !== 'quoted' && type !== 'reposted') continue
    if (
      !postLink &&
      (!isProfileEntity(entity) || outgoing || type !== 'reposted')
    )
      continue
    const externalId = entity.external_id || ''
    const handle =
      typeof entity.data.username === 'string' ? entity.data.username : ''
    const externalURL = entity.type.startsWith('instagram.')
      ? postLink &&
        typeof entity.data.shortcode === 'string' &&
        INSTAGRAM_SHORTCODE.test(entity.data.shortcode)
        ? `https://www.instagram.com/p/${entity.data.shortcode}/`
        : !postLink && INSTAGRAM_HANDLE.test(handle)
          ? `https://www.instagram.com/${handle}/`
          : ''
      : NUMERIC_ID.test(externalId)
        ? `https://x.com/i/${postLink ? 'web/status' : 'user'}/${externalId}`
        : !postLink && X_HANDLE.test(handle)
          ? `https://x.com/${handle}`
          : ''
    const href = entity.saved_collection_id
      ? collectionHref(entity.saved_collection_id)
      : externalURL
    if (!href) continue
    // A quoted or reposted post is kept by reference; its saved collection
    // says what it is, otherwise only the link remains.
    const text =
      (typeof entity.data.text === 'string' ? entity.data.text.trim() : '') ||
      entity.saved_text?.trim() ||
      entity.saved_summary?.trim() ||
      ''
    const name =
      typeof entity.data.name === 'string' ? entity.data.name.trim() : ''
    const key = `${outgoing ? 'out' : 'in'}:${type}:${entity.type}:${externalId || entity.saved_collection_id || entity.key}`
    // A profile card is its own account, so it never repeats an attribution.
    const attribution = postLink ? author : undefined
    const published =
      postLink && typeof entity.data.published_at === 'string'
        ? entity.data.published_at
        : ''
    const external = !entity.saved_collection_id
    const [icon, kind] = !postLink
      ? ['↻', '转发此帖的账号']
      : outgoing
        ? type === 'quoted'
          ? ['↘', '引用了这条帖子']
          : ['↻', '转发了这条帖子']
        : type === 'quoted'
          ? ['↖', '这条帖子引用了当前帖子']
          : ['↖', '这条帖子转发了当前帖子']
    const prior = cards.get(key)
    const account = postLink
      ? undefined
      : authorIdentity(entity, props.captured)
    // A live incoming relation can supply the saved link missing in an older snapshot.
    if (prior && (!prior.external || !entity.saved_collection_id)) {
      prior.author ??= attribution
      prior.account = fillAccount(prior.account, account)
      if (!prior.published && published) {
        prior.published = published
      }
      continue
    }
    cards.set(key, {
      outgoing,
      assets: postLink ? entity.assets || [] : [],
      collectionId: entity.saved_collection_id,
      author: attribution ?? prior?.author,
      account: fillAccount(account, prior?.account),
      published: published || prior?.published || '',
      key,
      icon,
      // Where the link leads belongs with its kind, not in a footer of its own.
      label: external
        ? `${kind} · 在${entity.type.startsWith('instagram.') ? 'Instagram' : 'X'}`
        : kind,
      text: postLink
        ? text || `帖子${externalId}`
        : name || (handle ? `@${handle}` : `账号${externalId}`),
      // A placeholder (e.g. post ID fallback) is plain text.
      parts: postLink
        ? richText(
            text || `帖子${externalId}`,
            text ? richContext(props.collection, entity) : {},
          )
        : [],
      lang: postLink && text ? entity.saved_lang : undefined,
      href,
      external,
    })
  }
  return [...cards.values()]
})
// Ties each card's link to its text (aria-labelledby).
const uid = `relation-${Math.random().toString(36).slice(2, 8)}`
/** Consecutive cards of one kind share a single context line above them. */
const groups = computed(() => {
  const result: {
    key: string
    icon: string
    label: string
    items: (typeof relations.value)[number][]
  }[] = []
  for (const card of relations.value) {
    const last = result.at(-1)
    if (last && last.label === card.label) last.items.push(card)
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
    :class="{ compact }"
    aria-label="帖子关联"
  >
    <section v-for="group in groups" :key="group.key" class="group">
      <!-- Plain text: the card below stays the only link. -->
      <p class="context">
        <span class="icon" aria-hidden="true">{{ group.icon }}</span>
        <span>{{ group.label }}</span>
      </p>
      <div
        v-for="relation in group.items"
        :key="relation.key"
        class="quote"
        :class="{ incoming: !relation.outgoing }"
      >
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
.incoming {
  border-left: 3px solid var(--link);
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
