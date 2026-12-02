<script setup vapor lang="ts">
import { computed } from 'vue'
import {
  hasReplyCard,
  postOrigin,
  savedOriginal,
  telegramPost,
} from '../telegram'
import AppLink from './ui/AppLink.vue'
import type { Collection } from '../api'
// Above a Telegram post's text: who it was forwarded from, and the post it
// replies to when no card (PostRelations) shows it, or the text it quotes
// of that post when one does. Nothing for any other post.
const props = defineProps<{ collection: Collection }>()
const origin = computed(() => {
  const post = telegramPost(props.collection)
  return post
    ? postOrigin(
        post,
        hasReplyCard(props.collection),
        savedOriginal(props.collection),
      )
    : {}
})
const LINE = 'origin m-0 mt-2.5 truncate text-13 text-subtle'
const LINK = 'text-link no-underline hover:underline'
</script>

<template>
  <p v-if="origin.forwarded" :class="LINE">
    转发自
    <AppLink
      v-if="origin.forwarded.href"
      :class="LINK"
      :href="origin.forwarded.href"
      >{{ origin.forwarded.name }}</AppLink><span v-else>{{
      origin.forwarded.name
    }}</span>
  </p>
  <p v-if="origin.reply" :class="LINE">
    <a
      :class="LINK"
      :href="origin.reply.href"
      target="_blank"
      rel="noopener noreferrer"
      >回复的动态</a
    ><template v-if="origin.reply.quote">：{{ origin.reply.quote }}</template>
  </p>
  <p v-if="origin.quote" :class="LINE">引用：{{ origin.quote }}</p>
</template>
