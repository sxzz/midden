<script setup vapor lang="ts">
import { computed } from 'vue'
import CollectionRow from './CollectionRow.vue'
import PlatformIcon from './ui/PlatformIcon.vue'
import TimeText from './ui/TimeText.vue'
import type { Collection } from '../api'
import type { RelationCard } from '../post-relations'

/*
 * The posts of an author's thread on one side of the post a page opens
 * (`threadCards`), in order, each drawn as a post of a list is, with the
 * line joining their avatars, as X and Threads draw a thread. The ones
 * before it lead down into it; the ones after it go on below it. A post
 * saved here is its own collection (`posts`) and links to its page, where
 * it is the post opened; one that is not shows what the thread knows of
 * it and links to it on its platform.
 */
const props = defineProps<{
  cards: RelationCard[]
  /** The saved collections of the cards' posts, as they are read. */
  posts: Map<string, Collection>
  side: 'before' | 'after'
  showSensitive?: boolean
}>()
const rows = computed(() =>
  props.cards.map((card, index) => ({
    card,
    collection: card.collectionId
      ? props.posts.get(card.collectionId)
      : undefined,
    line: {
      above: index > 0,
      // The last one before the post opened leads into it.
      below: index < props.cards.length - 1 || props.side === 'before',
    },
  })),
)
</script>

<template>
  <div class="post-thread" :class="side">
    <template v-for="row in rows" :key="row.card.key">
      <CollectionRow
        v-if="row.collection"
        :collection="row.collection"
        :show-sensitive="showSensitive"
        :thread="row.line"
        :selected="undefined"
        sort="published"
        enlarged-media
        hide-platform
      />
      <!-- Not saved here: its author, its time and what the thread says. -->
      <a
        v-else
        class="row thread-post text-inherit px-inset py-2.75 pressable no-underline gap-x-3 grid grid-cols-[2.75rem_minmax(0,1fr)] relative"
        :class="[
          row.line.above &&
            'before:(content-empty absolute left-[calc(var(--inset)+1.3125rem)] w-0.5 bg-separator top-0 h-[0.4375rem])',
          row.line.below &&
            'after:(content-empty absolute left-[calc(var(--inset)+1.3125rem)] w-0.5 bg-separator top-[3.6875rem] bottom-0)',
        ]"
        :href="row.card.href"
        :target="row.card.external ? '_blank' : undefined"
        :rel="row.card.external ? 'noopener noreferrer' : undefined"
      >
        <img
          v-if="row.card.author?.avatar"
          class="avatar rounded-full bg-fill size-11 object-cover"
          :src="row.card.author.avatar"
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
        />
        <span
          v-else
          class="avatar initials text-link font-semibold rounded-full bg-fill grid size-11 place-items-center text-17"
          aria-hidden="true"
          >{{ row.card.author?.name?.slice(0, 1) }}</span
        >
        <span class="min-w-0">
          <span
            class="head leading-[1.3] flex flex-wrap gap-x-1.5 min-w-0 items-baseline"
          >
            <strong
              v-if="row.card.author?.name"
              class="name font-semibold min-w-0 truncate text-16"
              :lang="row.card.author.lang"
              >{{ row.card.author.name }}</strong
            >
            <span
              class="byline text-subtle flex min-w-0 whitespace-nowrap overflow-hidden text-13 [&>*+*]:before:(mx-1.25 content-['·'])"
              ><span
                v-if="row.card.author?.handle"
                class="handle flex min-w-0 items-center"
                ><span class="min-w-0 truncate"
                  >@{{ row.card.author.handle }}</span
                ><PlatformIcon
                  :type="row.card.author.platform"
                  class="ml-[0.25em] flex-none" /></span
              ><span v-if="row.card.published" class="when flex-shrink-0"
                ><TimeText :at="row.card.published" /></span
            ></span>
          </span>
          <span
            class="text text-text leading-[1.45] mt-1 block whitespace-pre-wrap wrap-anywhere text-15"
            :lang="row.card.lang"
            >{{ row.card.text
            }}<span
              v-if="row.card.external"
              class="text-subtle ml-1"
              aria-hidden="true"
              >↗</span
            ></span
          >
        </span>
      </a>
    </template>
  </div>
</template>
