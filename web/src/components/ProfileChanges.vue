<script setup vapor lang="ts">
import { computed, onActivated, onUnmounted, shallowRef, watch } from 'vue'
import { errorText, previewURL, type Asset, type ProfileChanges } from '../api'
import {
  changeDays,
  lineNote,
  postLabel,
  type ImageLine,
  type PinnedPost,
  type PostsLine,
} from '../changes'
import { useHistory } from '../composables/useHistory'
import { useRetry } from '../composables/useRetry'
import { toast } from '../composables/useToast'
import { readCollection, readProfileChanges } from '../reads'
import { collectionRoute } from '../share'
import CollectionPost from './CollectionPost.vue'
import MediaViewer from './MediaViewer.vue'
import RevisionTimeline from './RevisionTimeline.vue'
import AppLink from './ui/AppLink.vue'
import EyeIcon from './ui/EyeIcon.vue'
import LoadError from './ui/LoadError.vue'
import LoadingImage from './ui/LoadingImage.vue'
import LockIcon from './ui/LockIcon.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'
const props = defineProps<{ id: string; showSensitive?: boolean }>()
const LABEL = 'm-0 text-13 font-medium text-subtle'
const LINE =
  'line px-inset py-3 [&+&]:(border-t border-t-solid border-separator)'
const VALUE = 'mx-0 mb-0 mt-1.5 flex gap-2 text-15 leading-[1.5]'
const TEXT = 'min-w-0 whitespace-pre-wrap no-underline [overflow-wrap:anywhere]'
const MARK = 'mark flex-none text-12 leading-5.5 text-subtle'
const POST_LINK = 'min-w-0 [overflow-wrap:anywhere] line-clamp-2 no-underline'
const IMAGE = 'image relative flex-none overflow-hidden bg-fill'
const SHAPE = {
  round: 'size-14 rounded-full',
  // Banners are about 3:1, old and new alike in size: two side by side,
  // with the arrow between them, fit the card on a phone.
  wide: 'aspect-3 w-[min(12.5rem,calc((100cqi-2.5rem)/2))] rounded-md',
}
const changes = shallowRef<ProfileChanges>()
const error = shallowRef('')
const loading = shallowRef(false)
let controller = new AbortController()
async function load() {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  loading.value = true
  try {
    const result = await readProfileChanges(props.id, undefined, signal)
    if (signal.aborted) return
    changes.value = result
    error.value = ''
  } catch (e) {
    if (!signal.aborted) error.value = errorText(e)
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

/**
 * The profile at each point of its history, moved through with the
 * timeline; the detail page shows only the current one.
 */
let historyController = new AbortController()
const history = useHistory(() => props.id, {
  signal: () => historyController.signal,
  report: (e) => toast(errorText(e)),
})
const {
  collection: shown,
  points,
  next,
  shownPoint,
  latestPoint,
  historyLoading,
  loadingPoint,
} = history
async function loadHistory() {
  const { signal } = historyController
  try {
    const result = await readCollection(props.id, signal)
    if (signal.aborted) return
    history.show(result)
    void history.historyPage()
  } catch {
    // The list of changes says what went wrong; without the profile there
    // is no timeline to show.
  }
}

watch(
  () => props.id,
  () => {
    changes.value = undefined
    void load()
    historyController.abort()
    historyController = new AbortController()
    history.reset()
    void loadHistory()
  },
  { immediate: true },
)
// Kept in the navigation cache: coming back after a refresh shows its change.
let mounted = false
onActivated(() => {
  if (mounted) {
    void load()
    void loadHistory()
  }
  mounted = true
})
onUnmounted(() => {
  controller.abort()
  historyController.abort()
})
const days = computed(() => changeDays(changes.value))
// The name and bio read in the profile's language (its bio's); the rest
// (the handle) has none of its own.
const textLang = (line: { key: string }) =>
  line.key === 'name' || line.key === 'bio' ? shown.value?.lang : undefined
// A pinned post's language goes with its own text, not its address.
const postLang = (post: PinnedPost) => (post.text ? post.lang : undefined)

// Sensitive images stay covered until tapped, unless all are shown.
const revealed = shallowRef<string[]>([])
watch(
  () => props.showSensitive,
  () => (revealed.value = []),
)
const hidden = (asset: Asset) =>
  asset.sensitive && !props.showSensitive && !revealed.value.includes(asset.id)
const sides = (line: ImageLine) => [
  ...(line.before ? [{ side: '原', asset: line.before }] : []),
  ...(line.after ? [{ side: '新', asset: line.after }] : []),
]
/** The pinned posts before, then after, each under its mark. */
const postSides = (line: PostsLine) => [
  ...line.before.map((post) => ({ side: '原', key: `b${post.id}`, post })),
  ...line.after.map((post) => ({ side: '新', key: `a${post.id}`, post })),
]
/** The images of the line being looked at, and which one. */
const viewing = shallowRef<{ assets: Asset[]; id: string }>()
function open(line: ImageLine, asset: Asset) {
  if (hidden(asset)) {
    revealed.value = [...revealed.value, asset.id]
    return
  }
  const assets = [line.before, line.after].filter(
    (a): a is Asset => !!a && !hidden(a),
  )
  viewing.value = { assets, id: asset.id }
}
// Not read: read again when it may work now.
useRetry(() => !!error.value && !loading.value, load)
</script>

<template>
  <div class="px-gutter">
    <LoadError v-if="error" :error="error" @retry="load" />
    <template v-if="!changes && loading">
      <SkeletonRows title :rows="3" avatar hint label="正在读取变化" />
      <SkeletonRows title :rows="2" avatar hint />
    </template>
    <!-- The profile at the point the timeline rests on. -->
    <section v-if="shown && points.length > 1" class="versions mb-5.5">
      <h2 class="heading text-subtle font-semibold mb-2 mt-0 px-1 text-15">
        资料版本
      </h2>
      <div class="card-surface overflow-hidden">
        <CollectionPost
          :class="
            loadingPoint &&
            'opacity-60 transition-opacity delay-100 duration-200'
          "
          :collection="shown"
          :show-sensitive="showSensitive"
          history
        />
        <div class="border-t border-separator border-t-solid">
          <RevisionTimeline
            :points="points"
            :selected-id="shownPoint"
            :latest-id="latestPoint"
            :more="!!next"
            :loading="historyLoading"
            label="资料版本"
            @select="history.preview"
            @more="history.historyPage(true)"
          />
        </div>
      </div>
    </section>
    <section
      v-for="day in days"
      :key="day.label"
      class="day mb-4.5 transition-opacity duration-200"
      :class="loading && 'opacity-60'"
    >
      <h2
        class="heading day-label text-subtle font-semibold mb-2 mt-0 px-1 text-15"
      >
        {{ day.label }}
      </h2>
      <ol class="m-0 p-0 list-none">
        <li
          v-for="entry in day.entries"
          :key="entry.id"
          class="entry change-entry"
        >
          <span
            class="time text-subtle leading-5 mb-1.5 block tabular-nums text-13"
            ><template v-if="entry.initial">初始状态 · </template
            ><TimeText :at="entry.datetime" form="clock"
          /></span>
          <div class="card-surface overflow-hidden">
            <div v-for="line in entry.lines" :key="line.key" :class="LINE">
              <p
                v-if="line.kind === 'flag'"
                class="flag text-text font-medium m-0 flex gap-1.5 items-center text-15"
              >
                <LockIcon v-if="line.locked" />{{ line.label }}
              </p>
              <template v-else>
                <p class="label" :class="LABEL">
                  {{ line.label
                  }}<span
                    v-if="!entry.initial && lineNote(line)"
                    class="note font-normal ml-1.5 before:content-['·_']"
                    >{{ lineNote(line) }}</span
                  >
                </p>
                <p
                  v-if="
                    entry.initial &&
                    (line.kind === 'posts' ? !line.after.length : !line.after)
                  "
                  :class="VALUE"
                >
                  无
                </p>
                <template v-if="line.kind === 'text'">
                  <p v-if="line.before" :class="VALUE">
                    <span :class="MARK" aria-hidden="true">原</span
                    ><del
                      :class="[TEXT, 'text-subtle']"
                      :lang="textLang(line)"
                      >{{ line.before }}</del
                    >
                  </p>
                  <p v-if="line.after" :class="VALUE">
                    <span v-if="!entry.initial" :class="MARK" aria-hidden="true"
                      >新</span
                    ><ins :class="TEXT" :lang="textLang(line)">{{
                      line.after
                    }}</ins>
                  </p>
                </template>
                <template v-else-if="line.kind === 'posts'">
                  <!-- Each post links to its collection when saved, else to
                       the platform. -->
                  <p
                    v-for="post in postSides(line)"
                    :key="post.key"
                    class="post"
                    :class="VALUE"
                  >
                    <span
                      v-if="!entry.initial"
                      :class="MARK"
                      aria-hidden="true"
                      >{{ post.side }}</span><AppLink
                      v-if="post.post.collection_id"
                      :to="collectionRoute(post.post.collection_id)"
                      class="text-link"
                      :class="POST_LINK"
                      :lang="postLang(post.post)"
                      >{{ postLabel(post.post) }}</AppLink
                    ><AppLink
                      v-else-if="post.post.url"
                      :href="post.post.url"
                      class="text-link"
                      :class="POST_LINK"
                      :lang="postLang(post.post)"
                      >{{ postLabel(post.post) }}</AppLink
                    ><span
                      v-else
                      :class="POST_LINK"
                      :lang="postLang(post.post)"
                      >{{ postLabel(post.post) }}</span
                    >
                  </p>
                </template>
                <div
                  v-else
                  class="mt-2 flex gap-2.5 items-center"
                  :class="[
                    line.shape,
                    line.shape === 'wide' && '[container-type:inline-size]',
                  ]"
                >
                  <!-- Old then new, an arrow between them when both exist. -->
                  <span
                    v-for="image in sides(line)"
                    :key="image.asset.id"
                    class="flex gap-2.5 min-w-0 items-center [&+&]:before:(text-subtle content-['→'])"
                  >
                    <button
                      type="button"
                      :class="[
                        IMAGE,
                        SHAPE[line.shape],
                        hidden(image.asset) &&
                          'blurred [&_img]:(scale-120 blur-[0.5rem])',
                      ]"
                      :aria-label="
                        hidden(image.asset)
                          ? '敏感内容，点按显示'
                          : `放大${image.side}${line.label}`
                      "
                      @click="open(line, image.asset)"
                    >
                      <LoadingImage
                        class="size-full object-cover !min-h-0"
                        :src="previewURL(image.asset)"
                        alt=""
                      />
                      <span
                        v-if="hidden(image.asset)"
                        class="text-white bg-black/25 grid inset-0 place-items-center absolute"
                        ><EyeIcon
                      /></span>
                    </button>
                  </span>
                </div>
              </template>
            </div>
          </div>
        </li>
      </ol>
    </section>
    <p
      v-if="changes && !days.length"
      class="footnote text-subtle leading-[1.5] m-0 px-1 py-6 text-center text-13"
    >
      还没有资料变化
    </p>
    <p
      v-if="changes?.truncated"
      class="footnote text-subtle leading-[1.5] m-0 px-1 text-13"
    >
      只比较了最近1000个版本，更早的修改未列出。
    </p>
    <MediaViewer
      v-if="viewing"
      :assets="viewing.assets"
      :initial-id="viewing.id"
      :collection-id="id"
      @close="viewing = undefined"
    />
  </div>
</template>
