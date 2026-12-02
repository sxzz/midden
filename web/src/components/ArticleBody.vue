<script setup vapor lang="ts">
import { computed } from 'vue'
import { articleCover, articleNodes, articleOf } from '../article'
import { richContext } from '../rich-text'
import ArticleText from './ArticleText.vue'
import MediaGallery from './MediaGallery.vue'
import PostRelations from './PostRelations.vue'
import TimeText from './ui/TimeText.vue'
import type { Collection } from '../api'
// An X Article in full, in place of the post's body: its title, cover and
// blocks, as the post that publishes it keeps it (article.ts).
const props = defineProps<{
  collection: Collection
  showSensitive?: boolean
  /** Show embedded posts' authors as the capture recorded them. */
  captured?: boolean
  lang?: string
}>()
const article = computed(() => articleOf(props.collection))
const cover = computed(() => articleCover(props.collection))
const nodes = computed(() =>
  article.value
    ? articleNodes(
        article.value,
        props.collection.assets ?? [],
        richContext(props.collection),
      )
    : [],
)
const TEXT =
  'mt-3 mb-0 whitespace-pre-wrap [overflow-wrap:anywhere] text-16 leading-[1.7]'
const LIST = 'mt-3 mb-0 pl-6 text-16 leading-[1.7] [overflow-wrap:anywhere]'
</script>

<template>
  <div v-if="article" class="article" :lang="lang">
    <h2
      class="article-title leading-[1.3] font-bold mb-0 mt-3 [overflow-wrap:anywhere] text-22"
    >
      {{ article.title }}
    </h2>
    <p
      v-if="article.edited_at"
      class="article-edited text-subtle mb-0 mt-1.5 text-13"
    >
      编辑于<TimeText :at="article.edited_at" form="long" />
    </p>
    <MediaGallery
      v-if="cover"
      :assets="[cover]"
      :collection="collection"
      :show-sensitive="showSensitive"
    />
    <template v-for="(node, index) in nodes" :key="index">
      <h3
        v-if="node.kind === 'text' && node.type === 'heading'"
        class="article-heading leading-[1.35] font-bold mb-0 [overflow-wrap:anywhere]"
        :class="node.level === 1 ? 'mt-6 text-20' : 'mt-5 text-18'"
      >
        <ArticleText :runs="node.runs" />
      </h3>
      <blockquote
        v-else-if="node.kind === 'text' && node.type === 'quote'"
        class="article-quote mx-0 pl-3.5 border-separator border-l-[0.1875rem] border-l-solid"
        :class="TEXT"
      >
        <ArticleText :runs="node.runs" />
      </blockquote>
      <p
        v-else-if="node.kind === 'text'"
        class="article-paragraph"
        :class="TEXT"
      >
        <ArticleText :runs="node.runs" />
      </p>
      <ol
        v-else-if="node.kind === 'list' && node.ordered"
        class="article-list list-decimal"
        :class="LIST"
      >
        <li v-for="(item, at) in node.items" :key="at" class="pl-1">
          <ArticleText :runs="item" />
        </li>
      </ol>
      <ul
        v-else-if="node.kind === 'list'"
        class="article-list list-disc"
        :class="LIST"
      >
        <li v-for="(item, at) in node.items" :key="at" class="pl-1">
          <ArticleText :runs="item" />
        </li>
      </ul>
      <figure v-else-if="node.kind === 'image'" class="article-image m-0">
        <MediaGallery
          :assets="node.media"
          :collection="collection"
          :show-sensitive="showSensitive"
        />
        <figcaption
          v-if="node.caption"
          class="text-subtle leading-[1.5] mt-1.5 [overflow-wrap:anywhere] text-13"
        >
          {{ node.caption }}
        </figcaption>
      </figure>
      <PostRelations
        v-else-if="node.kind === 'post'"
        class="article-post mt-3"
        :collection="collection"
        :embedded="node.id"
        :captured="captured"
        :show-sensitive="showSensitive"
      />
      <pre
        v-else-if="node.kind === 'code'"
        class="article-code leading-[1.55] mb-0 mt-3 p-3 rounded-lg bg-fill [font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace] overflow-x-auto text-13"
      ><code>{{ node.code }}</code></pre>
      <hr
        v-else-if="node.kind === 'divider'"
        class="article-divider mb-2 mt-5 border-none bg-separator h-px"
      />
    </template>
  </div>
</template>
