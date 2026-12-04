<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { call, client, type Asset, type Collection } from '../api'
import { toastFailure } from '../composables/useToast'
import { mediaRemovals } from '../media-removals'
import { platformOf } from '../platforms'
import {
  isRemoved,
  isRestoring,
  keptStatus,
  restoreLabel,
  storageSize,
} from '../presentation'
import { shareSlug } from '../share'
import {
  clock,
  fileKind,
  linkPreview,
  postFiles,
  reactions,
  telegramPost,
  topReactions,
  type FileInfo,
} from '../telegram'
import { can } from '../user'
import CustomEmoji from './ui/CustomEmoji.vue'
// Below a post's media: the files attached to it (documents that are
// neither image nor video, each to download or, for sound, to play), its
// link preview (Telegram, Threads), a Threads post's topic, and a Telegram
// post's reactions.
const props = defineProps<{
  collection: Collection
  /**
   * A list row: files as one line each, and the reactions most given on
   * one short line; no preview.
   */
  compact?: boolean
}>()
const post = computed(() => telegramPost(props.collection))
const root = computed(() =>
  props.collection.graph?.entities.find(
    (entity) => entity.key === props.collection.graph?.root,
  ),
)
const files = computed(() => postFiles(props.collection))
const preview = computed(() =>
  props.compact || !root.value ? undefined : linkPreview(root.value),
)
/** A Threads post's topic, linked to its posts on the platform. */
const topic = computed(() => {
  const value = root.value?.data.topic
  const name =
    value && typeof value === 'object' && 'name' in value ? value.name : ''
  if (props.compact || typeof name !== 'string' || !name) return
  return {
    name,
    href: platformOf(root.value!.type)?.text.hashtagURL?.(name),
  }
})
const reacted = computed(() => (post.value ? reactions(post.value) : []))
const top = computed(() => topReactions(reacted.value))
// A reaction's emoji, at the size and height the text's emoji take
// (RichText): centred on the count's digits.
const EMOJI = 'text-[1.2em] leading-[0] align-[-0.05em]'
const busy = shallowRef(false)
const canRestore = computed(() => !shareSlug.value && can.delete)

const ICONS: Record<string, string> = {
  voice: 'i-lucide-mic',
  audio: 'i-lucide-music',
  video: 'i-lucide-film',
  round: 'i-lucide-film',
}
const icon = (info: FileInfo) => ICONS[info.type ?? ''] ?? 'i-lucide-file'
const playable = (asset: Asset) =>
  asset.state === 'ready' && !!asset.url && !!asset.mime?.startsWith('audio/')
/** What the file is and how large, in one line. */
function facts(asset: Asset, info: FileInfo) {
  const sound = [info.performer, info.title].filter(Boolean).join(' – ')
  return [
    fileKind(info),
    info.size ? storageSize(info.size) : '',
    info.duration === undefined ? '' : clock(info.duration),
    info.name && sound ? sound : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
const title = (info: FileInfo) =>
  info.name ||
  [info.performer, info.title].filter(Boolean).join(' – ') ||
  fileKind(info)
/** What stands where the download would be, when the file is not here. */
function status(asset: Asset) {
  if (isRemoved(asset) || isRestoring(asset)) return keptStatus(asset)
  if (asset.state === 'pending') return '保存中'
  if (asset.state === 'failed') return '保存失败'
  return ''
}
/** Download a file left out for its size, or restore one removed. */
async function restore(asset: Asset) {
  if (busy.value) return
  busy.value = true
  try {
    await call(
      client['media-removals'].restore.$post({
        json: { collection: props.collection.id, asset: asset.id },
      }),
    )
    mediaRemovals.value++
  } catch (error) {
    toastFailure(error)
  } finally {
    busy.value = false
  }
}
const ACTION =
  'file-action shrink-0 p-0 text-14 text-link no-underline hover:underline disabled:opacity-50'
</script>

<template>
  <ul
    v-if="files.length"
    class="files m-0 mt-3 p-0 list-none flex flex-col gap-2"
    :aria-label="`${files.length}个文件`"
  >
    <li
      v-for="file in files"
      :key="file.asset.id"
      class="file px-3 py-2.5 rounded-xl bg-fill"
    >
      <div class="flex gap-3 min-w-0 items-center">
        <span
          class="text-subtle shrink-0 size-5"
          :class="icon(file.info)"
          aria-hidden="true"
        />
        <span class="flex-1 min-w-0">
          <span class="file-name block truncate text-15">{{
            title(file.info)
          }}</span>
          <span class="file-facts text-subtle block truncate text-13">{{
            facts(file.asset, file.info)
          }}</span>
        </span>
        <template v-if="!compact">
          <a
            v-if="file.asset.state === 'ready' && file.asset.download_url"
            :class="ACTION"
            :href="file.asset.download_url"
            >下载</a
          >
          <button
            v-else-if="isRemoved(file.asset) && canRestore"
            type="button"
            :class="ACTION"
            :disabled="busy"
            @click="restore(file.asset)"
          >
            {{ restoreLabel(file.asset) }}
          </button>
        </template>
      </div>
      <p
        v-if="status(file.asset)"
        class="file-status text-subtle m-0 mt-1 pl-8 text-13"
      >
        {{ status(file.asset) }}
      </p>
      <audio
        v-if="!compact && playable(file.asset)"
        class="mt-2 h-9 w-full block"
        controls
        preload="none"
        :src="file.asset.url"
      />
    </li>
  </ul>
  <a
    v-if="preview"
    class="link-preview text-inherit mt-3 px-3 py-2.5 rounded-xl bg-fill pressable no-underline block"
    :href="preview.url"
    target="_blank"
    rel="noopener noreferrer"
  >
    <span v-if="preview.site" class="text-subtle block truncate text-13">{{
      preview.site
    }}</span>
    <span v-if="preview.title" class="font-semibold block truncate text-15">{{
      preview.title
    }}</span>
    <span
      v-if="preview.description"
      class="text-subtle leading-[1.5] line-clamp-3 text-14"
      >{{ preview.description }}</span
    >
    <span v-if="!preview.title" class="text-link block truncate text-14">{{
      preview.url
    }}</span>
  </a>
  <a
    v-if="topic"
    class="topic text-link mt-3 px-2.5 py-0.75 rounded-full bg-fill pressable no-underline inline-flex gap-1 items-center text-13"
    :href="topic.href"
    target="_blank"
    rel="noopener noreferrer"
    :aria-label="`话题：${topic.name}`"
    ><span class="i-lucide-hash size-3.5" aria-hidden="true" />{{
      topic.name
    }}</a
  >
  <ul
    v-if="compact && reacted.length"
    class="reactions text-subtle m-0 mt-1.5 p-0 list-none flex flex-wrap gap-x-2.5 gap-y-1 tabular-nums text-13"
    aria-label="回应"
  >
    <li v-for="(reaction, index) in top.shown" :key="index">
      <CustomEmoji
        v-if="reaction.emoji"
        :emoji="reaction.emoji"
        :alt="reaction.label"
      /><span v-else :class="EMOJI">{{ reaction.label }}</span>
      {{ reaction.count }}
    </li>
    <li v-if="top.more" :aria-label="`另有${top.more}种回应`">
      +{{ top.more }}
    </li>
  </ul>
  <ul
    v-else-if="reacted.length"
    class="reactions m-0 mt-3 p-0 list-none flex flex-wrap gap-1.5"
    aria-label="回应"
  >
    <li
      v-for="(reaction, index) in reacted"
      :key="index"
      class="px-2.5 py-0.75 rounded-full bg-fill tabular-nums text-13"
    >
      <CustomEmoji
        v-if="reaction.emoji"
        :emoji="reaction.emoji"
        :alt="reaction.label"
      /><span v-else :class="EMOJI">{{ reaction.label }}</span>
      {{ reaction.count }}
    </li>
  </ul>
</template>
