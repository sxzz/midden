<script setup vapor lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { menuOpener, type MenuOpener } from '../action-menu'
import {
  call,
  client,
  safeURL,
  type Asset,
  type Collection,
  type RemovalEffect,
  type RemovalTarget,
  type Share,
  type VideoRemoval,
  type Watch,
} from '../api'
import { useAside } from '../aside'
import { profileHandle } from '../captures'
import { useCollectionDetail } from '../composables/useCollectionDetail'
import { useThreadPosts } from '../composables/useThreadPosts'
import { toast, toastFailure } from '../composables/useToast'
import { useVideoRemoval } from '../composables/useVideoRemoval'
import { useWatch } from '../composables/useWatch'
import { useEntryState } from '../entry-state'
import { hasSidebar } from '../layout'
import {
  mediaRemovals,
  mediaRemoved,
  withRemovedMedia,
} from '../media-removals'
import { DEFAULT_PLATFORM, platformIdOf } from '../platforms'
import { incomingTitle, relationCards, threadCards } from '../post-relations'
import { isRemoved, isUnavailable, present } from '../presentation'
import { accountKey, relationQuery, type Rel } from '../relation-filter'
import { isProfileEntity } from '../relations'
import { scrollToElement } from '../scroll-restore'
import { collectionRoute, shareSlug } from '../share'
import { rememberKind } from '../titles'
import { can } from '../user'
import CollectionAnnotations from './CollectionAnnotations.vue'
import CollectionPost from './CollectionPost.vue'
import DeleteSheet from './DeleteSheet.vue'
import LinkRows from './LinkRows.vue'
import MediaRemovalSheet from './MediaRemovalSheet.vue'
import PostRelations from './PostRelations.vue'
import PostThread from './PostThread.vue'
import ProfileCollections from './ProfileCollections.vue'
import RevisionTimeline from './RevisionTimeline.vue'
import ShareSheet from './ShareSheet.vue'
import ActionMenu from './ui/ActionMenu.vue'
import AppLink from './ui/AppLink.vue'
import CollectionSkeleton from './ui/CollectionSkeleton.vue'
import ListRow from './ui/ListRow.vue'
import ListSection from './ui/ListSection.vue'
import LoadError from './ui/LoadError.vue'
import Spinner from './ui/Spinner.vue'
import UpdateSheet from './UpdateSheet.vue'
import VideoRemovalSheet from './VideoRemovalSheet.vue'
import WatchSheet from './WatchSheet.vue'
const props = defineProps<{
  id: string
  savedAt?: string
  showSensitive?: boolean
}>()
const emit = defineEmits<{
  /** This collection is deleted; `withPosts` when its posts went too. */
  deleted: [id: string, withPosts: boolean]
  /** Collections listed under it were deleted. */
  removed: [ids: string[], withPosts: boolean]
  updated: [collection: Collection]
  annotationsSaved: []
}>()
const {
  collection,
  error,
  retry,
  busy,
  record,
  points,
  next,
  latestPoint,
  shownPoint,
  latestRevision,
  lastCaptured,
  historyLoading,
  loadingPoint,
  confirmDelete,
  available,
  availabilityKnown,
  trendable,
  changeable,
  follows,
  followChangeable,
  historyPage,
  preview,
  reload,
  update,
  started,
  updating,
  older,
  checkAvailability,
  membersVersion,
} = useCollectionDetail(
  () => props.id,
  (collection) => emit('updated', collection),
)
// A historical revision does not carry the collection's own save date, so keep
// the last one we learned and hand it to the post.
const savedAt = shallowRef(props.savedAt)
watch(
  () => props.savedAt || collection.value?.saved_at,
  (value) => {
    if (value) savedAt.value = value
  },
  { immediate: true },
)
// The frame's title names what this is once it is known.
watch(collection, (value) => value && rememberKind(value), { immediate: true })
const isProfile = computed(() =>
  collection.value?.graph?.entities.some(
    (entity) =>
      entity.key === collection.value?.graph?.root && isProfileEntity(entity),
  ),
)
/**
 * Each follow count opens the library's accounts under the relations filter from
 * this profile; behind a share they stay plain numbers, as the share
 * refuses the filter.
 */
const followLinks = computed(() => {
  const root = collection.value?.graph?.entities.find(
    (entity) => entity.key === collection.value?.graph?.root,
  )
  if (shareSlug.value || !root || !isProfileEntity(root)) return undefined
  const key = accountKey(root)
  const to = (rel: Rel) => ({
    name: 'collections',
    query: relationQuery(key, rel),
  })
  return {
    following: to('following'),
    followers: to('followers'),
    mutual: to('mutual'),
  }
})
const followRows = [
  { rel: 'following', label: '关注' },
  { rel: 'followers', label: '粉丝' },
  { rel: 'mutual', label: '互关' },
] as const
// The related list is this profile's own timeline, so the posts it holds by a
// repost relation were reposted by this profile and say so.
const profileName = computed(() =>
  collection.value ? present(collection.value).name : '',
)
const link = computed(() => collection.value && safeURL(collection.value.url))
/**
 * Authors as captured or as last seen, for the card and the posts quoting or
 * reposting it: chosen in the menu, and offered only when the two differ.
 */
const captured = shallowRef(false)
watch(
  () => props.id,
  () => (captured.value = false),
)
const profileChanged = computed(
  () => !!collection.value && !!present(collection.value).profileChanged,
)
/**
 * The posts and accounts quoting or reposting this post, in a section of
 * their own under it, headed by their counts alone (「3条引用 · 2次转发」).
 */
const quotedBy = computed(() =>
  collection.value ? incomingTitle(relationCards(collection.value)) : '',
)
/**
 * The author's own thread around the post, drawn as posts above and below
 * it (PostThread), each read from its own saved collection.
 */
const thread = computed(() =>
  collection.value ? threadCards(collection.value) : { before: [], after: [] },
)
const { posts: threadPosts } = useThreadPosts(() =>
  [...thread.value.before, ...thread.value.after].flatMap((card) =>
    card.collectionId ? [card.collectionId] : [],
  ),
)
/**
 * A post opened inside a thread is brought to the top of the window, its
 * thread's earlier posts above it, once: the entry of history keeps that
 * it was, so coming back to the page leaves it where the reader was
 * (scroll-restore). Kept by the page, not the collection, so the same post
 * opened again from a link starts at the post again.
 */
const placed = useEntryState(`thread-placed:${props.id}`, false)
watch(
  () => !!collection.value && thread.value.before.length > 0,
  async (inThread) => {
    if (!inThread || placed.value) return
    placed.value = true
    await nextTick()
    // The page's own post: other pages kept in the page cache are out of
    // the document.
    const element = document.querySelector(
      `[data-thread-main="${CSS.escape(props.id)}"]`,
    )
    if (element) scrollToElement(element)
  },
  { immediate: true },
)
const handle = computed(() =>
  collection.value
    ? profileHandle(collection.value.url, present(collection.value).handle)
    : '',
)
/**
 * A profile's history is read on the profile tab of its history, with the timeline
 * through its versions; the page is there once either has anything.
 */
const changesPage = computed(
  () => isProfile.value && (changeable.value || points.value.length > 1),
)
/**
 * Where history opens (CollectionHistory): an account always on profile, which says
 * when it has no changes yet; a post on its counts. None when it has nothing.
 */
const history = computed(() => {
  if (isProfile.value)
    return changesPage.value || trendable.value || followChangeable.value
      ? 'history'
      : undefined
  return trendable.value ? 'history-data' : undefined
})
// Behind a public link the page only reads: no capture, notes or deletion.
const shared = computed(() => !!shareSlug.value)
// What the signed-in user may do here (user.ts): a viewer only reads too.
const updatable = computed(() => !shared.value && can.capture)
const annotatable = computed(() => !shared.value && can.organize)
const shareable = computed(() => !shared.value && can.share)
const deletable = computed(() => !shared.value && can.delete)
/**
 * From 1000px the sidebar beside the page (AsideDetail) holds the update,
 * the follows and the pages of records, so the column keeps the content;
 * narrower, and behind a public link, the page lists them as before.
 */
const sidebarShown = hasSidebar
const aside = computed(() => sidebarShown.value && !shared.value)
/** The card's ⋯: sharing (beside the sidebar) and the deletions. */
const menu = shallowRef<MenuOpener>()
const menuOpen = shallowRef(false)
function openMenu(event: MouseEvent) {
  menu.value = menuOpener(event)
  menuOpen.value = true
}
watch(
  () => props.id,
  () => (menuOpen.value = false),
)
/** A choice in the menu: it closes, then the choice opens its own sheet. */
function choose(action: () => void) {
  menuOpen.value = false
  action()
}
/** The owner's links that make this collection public, so none surprises. */
const exposure = shallowRef<Share[]>([])
const sharing = shallowRef(false)
async function loadExposure() {
  if (!shareable.value) return
  const id = props.id
  try {
    const found = await call(client.shares.$get({ query: { collection: id } }))
    // An answer without a list, as from an older server, shows nothing.
    if (id === props.id) exposure.value = Array.isArray(found) ? found : []
  } catch {
    // Without an answer the row only offers to share.
  }
}
watch(
  () => props.id,
  () => {
    exposure.value = []
    void loadExposure()
  },
  { immediate: true },
)
const sharedDirectly = computed(() =>
  exposure.value.some(
    (s) => s.target === 'collection' && s.target_id === props.id,
  ),
)
/** Whether and how it is public, for the sidebar's capture section. */
const exposureText = computed(() =>
  sharedDirectly.value ? '已公开' : exposureHint.value,
)
const exposureHint = computed(() => {
  const folders = exposure.value
    .filter((s) => s.target === 'folder')
    .map((s) => `「${s.name}」`)
  const profile = exposure.value.some(
    (s) => s.target === 'collection' && s.target_id !== props.id,
  )
  return [
    folders.length && `已随收藏夹${folders.join('')}公开`,
    profile && '已随所在账号公开',
  ]
    .filter(Boolean)
    .join('；')
})
/** The update sheet, with the options that apply to this collection. */
const updateSheet = shallowRef(false)
watch(
  () => props.id,
  () => (updateSheet.value = false),
)
function startUpdate() {
  updateSheet.value = true
}
function updateStarted(recordId: string) {
  updateSheet.value = false
  started(recordId)
}
/** A profile's scheduled update, edited in a sheet of its own. */
const {
  trailing: watchTrailing,
  hint: watchHint,
  changed: watchSaved,
} = useWatch(() =>
  isProfile.value && updatable.value
    ? { target: 'collection', id: props.id }
    : undefined,
)
const watchSheet = shallowRef(false)
watch(
  () => props.id,
  () => (watchSheet.value = false),
)
// The desktop sidebar shows what this page loaded, beside it.
useAside(() => ({
  id: props.id,
  collection: collection.value,
  savedAt: savedAt.value,
  lastCaptured: lastCaptured.value || undefined,
  follows: follows.value,
  points: points.value,
  morePoints: !!next.value,
  record: record.value,
  updating: updating.value,
  history: history.value,
  watch: watchTrailing.value
    ? { label: watchTrailing.value, hint: watchHint.value }
    : undefined,
  exposure: shareable.value ? exposureText.value || undefined : undefined,
  actions: !updatable.value
    ? undefined
    : {
        update: startUpdate,
        editWatch: isProfile.value
          ? () => (watchSheet.value = true)
          : undefined,
        share: shareable.value ? () => (sharing.value = true) : undefined,
        disabled: busy.value || loadingPoint.value || !available.value,
      },
}))
function watchChanged(w: Watch | undefined) {
  watchSaved(w)
  watchSheet.value = false
}
/** The removal being confirmed: all of a post's media. */
const removal = shallowRef<{ target: RemovalTarget; title: string }>()
watch(
  () => props.id,
  () => (removal.value = undefined),
)
/** A post's media still stored or to be stored, for deleting all post media. */
const removable = computed(
  () =>
    !isProfile.value &&
    !!collection.value?.assets.some(
      (asset) => !asset.purpose && !isRemoved(asset) && !isUnavailable(asset),
    ),
)
function removeAll() {
  removal.value = {
    target: { ids: [props.id] },
    title: '删除这条动态的所有媒体？',
  }
}
/** Delete all videos of a profile: its confirmation, then the job it starts. */
const videoSheet = shallowRef(false)
watch(
  () => props.id,
  () => (videoSheet.value = false),
)
const videoRemoval = useVideoRemoval(() =>
  isProfile.value && deletable.value ? props.id : undefined,
)
const videoProgress = computed(() => {
  const running = videoRemoval.running.value
  return running?.effect
    ? `${running.removed} / ${running.effect.videos}`
    : undefined
})
function videoRemovalStarted(removal: VideoRemoval) {
  videoSheet.value = false
  videoRemoval.started(removal)
}
// Media removed from the viewer, opened here or from a list.
watch(mediaRemovals, () => {
  void reload()
})
// One media item removed from the viewer shows as removed in place.
watch(mediaRemoved, (change) => {
  const shown = collection.value
  if (change && shown?.id === change.collection)
    collection.value = withRemovedMedia(shown, change.asset, change.effect)
})
function removed(effect: RemovalEffect) {
  removal.value = undefined
  toast(`已删除${effect.media}个媒体`)
  void reload()
}
/**
 * Restore / redownload: the original comes back as it was, linked back at once or
 * downloaded again from its own address, never by capturing the post or
 * profile again. Read again, the item shows, or shows downloading over its kept
 * thumbnail until the download is in (followed by `useCollectionDetail`).
 */
async function restore(asset: Asset) {
  try {
    await call(
      client['media-removals'].restore.$post({
        json: { collection: props.id, asset: asset.id },
      }),
    )
  } catch (e) {
    toastFailure(e)
    return
  }
  void reload()
}
// The card's corner, as X has its buttons beside a post or a profile. On a
// phone a post's update button is a round icon like open original beside it,
// so the name keeps the room to stay on one line; a profile has one button
// fewer there, so its update keeps the label.
const PILL =
  'card-pill update h-8.5 inline-flex items-center gap-1.5 rounded-full px-3 text-14 font-bold whitespace-nowrap max-rail:(border border-solid border-separator)'
/** A post's narrow pill: a round icon, its label hidden. */
const PILL_ROUND = 'max-rail:(w-8.5 justify-center p-0)'
const PILL_BUTTON =
  'bg-primary-fill text-white rail:hover:not-disabled:bg-[color-mix(in_srgb,var(--primary-fill)_88%,#000)] max-rail:(bg-card text-text not-disabled:active:bg-fill not-disabled:hover:bg-fill)'
const PILL_LINK =
  'border border-solid border-separator bg-card text-link pressable'
const CARD_BUTTON =
  'card-button size-8.5 grid place-items-center rounded-full border border-solid border-separator bg-card text-text pressable'
</script>

<template>
  <LoadError v-if="error" :error="error" @retry="retry" />
  <ListSection v-if="!collection && !error"
    ><CollectionSkeleton detail
  /></ListSection>
  <template v-if="collection">
    <!-- Beside the sidebar the update is there; only a capture service out
         of reach says so here, over the content. -->
    <ListSection
      v-if="updatable && aside && availabilityKnown && !available"
      plain
    >
      <p
        class="banner unavailable text-subtle leading-[1.5] m-0 px-inset py-3 card-surface flex flex-wrap gap-x-3 gap-y-2 items-center justify-between text-14"
        role="status"
      >
        <span>采集服务暂时连不上，现在不能更新。</span
        ><button
          type="button"
          class="retry text-link font-semibold px-3.5 py-1.5 border border-separator rounded-full border-solid pressable flex-none text-14"
          @click="checkAvailability"
        >
          重试连接
        </button>
      </p>
    </ListSection>
    <ListSection>
      <PostThread
        v-if="thread.before.length"
        :cards="thread.before"
        :posts="threadPosts"
        side="before"
        :show-sensitive="showSensitive"
      />
      <!-- The collection stays on screen while the timeline fetches a
           point, so what changed between the two reads as a change. -->
      <CollectionPost
        :data-thread-main="id"
        :captured="captured"
        class="scroll-mt-[calc(var(--app-inset-top)+0.75rem)] rail:scroll-mt-[calc(var(--app-inset-top)+4.25rem)]"
        :class="
          loadingPoint && 'opacity-60 transition-opacity delay-100 duration-200'
        "
        :thread-above="thread.before.length > 0"
        :aria-current="
          thread.before.length + thread.after.length > 0 ? 'true' : undefined
        "
        :collection="collection"
        :saved-at="savedAt"
        :last-captured="lastCaptured"
        :show-sensitive="showSensitive"
        :editable="updatable"
        :facts-aside="sidebarShown"
        @restore="restore"
      >
        <!-- The card's corner at every width: update when no sidebar holds it
             (the owner's), open original (on public pages too; a profile's
             own line under its name links there instead), then overflow. -->
        <template #actions>
          <template v-if="updatable && !aside">
            <AppLink
              v-if="updating && record"
              :class="[PILL, PILL_LINK, !isProfile && PILL_ROUND]"
              :to="{ name: 'capture', params: { id: record } }"
              title="更新中，查看进度"
              aria-label="更新中，查看进度"
              ><Spinner label="正在更新" /><span
                class="label"
                :class="!isProfile && 'max-rail:hidden'"
                >更新中</span
              ></AppLink
            >
            <!-- Named apart from its label, which a phone hides. -->
            <button
              v-else
              type="button"
              :class="[PILL, PILL_BUTTON, !isProfile && PILL_ROUND]"
              :aria-label="busy || updating ? '正在更新' : '更新'"
              :title="busy || updating ? '正在更新' : '更新'"
              :disabled="busy || updating || loadingPoint || !available"
              @click="startUpdate"
            >
              <Spinner v-if="busy || updating" label="正在更新" /><span
                v-else
                class="i-lucide-refresh-cw size-4"
                aria-hidden="true"
              />
              <span
                class="label"
                :class="!isProfile && 'max-rail:hidden'"
                aria-hidden="true"
                >{{ busy || updating ? '正在更新…' : '更新' }}</span
              >
            </button>
          </template>
          <AppLink
            v-if="link && !isProfile"
            :class="CARD_BUTTON"
            :href="link"
            aria-label="打开原文"
            title="打开原文"
            ><span class="i-lucide-external-link size-4.5" aria-hidden="true"
          /></AppLink>
          <button
            type="button"
            :class="CARD_BUTTON"
            aria-label="更多操作"
            title="更多操作"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            @click="openMenu"
          >
            <span class="i-lucide-ellipsis size-5" aria-hidden="true" />
          </button>
        </template>
      </CollectionPost>
      <PostThread
        v-if="thread.after.length"
        :cards="thread.after"
        :posts="threadPosts"
        side="after"
        :show-sensitive="showSensitive"
        class="relative before:(bg-separator h-px content-empty left-inset right-0 top-0 absolute)"
      />
    </ListSection>
    <ListSection v-if="quotedBy" :title="quotedBy" class="quoted-by">
      <PostRelations
        :collection="collection"
        incoming
        :captured="captured"
        :show-sensitive="showSensitive"
      />
    </ListSection>
    <ListSection v-if="follows && !aside" title="关系网">
      <!-- What stored follows say, not the profile's own counts. -->
      <!-- The tiles span the card, the inset their outer padding: a tile's
           shade reaches the card's edges, as a row's. -->
      <dl class="follows m-0 flex">
        <div
          v-for="row in followRows"
          :key="row.rel"
          class="py-3 text-center flex-1 relative first:pl-inset last:pr-inset"
          :class="followLinks && 'pressable'"
        >
          <dt class="text-subtle text-13">{{ row.label }}</dt>
          <dd class="font-semibold mx-0 mb-0 mt-0.5 tabular-nums text-17">
            <!-- The whole tile is the link; see .follow-link::after. -->
            <AppLink
              v-if="followLinks"
              :to="followLinks[row.rel]"
              class="text-link no-underline after:(content-empty inset-0 absolute)"
              :aria-label="`${row.label} ${follows[row.rel]}，在收藏库中查看`"
              >{{ follows[row.rel] }}</AppLink><template v-else>{{
              follows[row.rel]
            }}</template>
          </dd>
        </div>
      </dl>
    </ListSection>
    <!-- A profile's timeline is on the profile tab of its history. -->
    <ListSection v-if="!isProfile && points.length > 1" title="内容变化">
      <RevisionTimeline
        :points="points"
        :selected-id="shownPoint"
        :latest-id="latestPoint"
        :more="!!next"
        :loading="historyLoading"
        label="内容版本"
        @select="preview"
        @more="historyPage(true)"
      />
    </ListSection>
    <template v-if="!aside">
      <!-- What is left of the old list: scheduled updates, and retry when the capture
           service is out of reach; then the pages about it. Update, open original
           and public share are on the card. -->
      <ListSection
        v-if="updatable && (isProfile || !available || (record && !updating))"
        class="update"
      >
        <!-- While it runs the card's update button leads to it; after, this does. -->
        <ListRow
          v-if="record && !updating"
          label="查看进度"
          chevron
          :to="{ name: 'capture', params: { id: record } }"
        />
        <ListRow
          v-if="isProfile"
          label="定期更新"
          :hint="watchHint"
          :trailing="watchTrailing"
          chevron
          @select="watchSheet = true"
        />
        <ListRow
          v-if="!available"
          label="重试连接采集服务"
          @select="checkAvailability"
        />
      </ListSection>
      <ListSection v-if="history || follows">
        <ListRow
          v-if="history"
          :label="isProfile ? '历史' : '统计趋势'"
          chevron
          :to="collectionRoute(id, history)"
        />
        <ListRow
          v-if="follows"
          label="关系图谱"
          chevron
          :to="collectionRoute(id, 'graph')"
        />
      </ListSection>
    </template>
    <!-- The reader's own notes: open under a post, folded under an account. -->
    <ListSection v-if="annotatable">
      <CollectionAnnotations
        :id="id"
        :key="id"
        :folded="isProfile"
        @saved="emit('annotationsSaved')"
      />
    </ListSection>
    <!-- The card's overflow menu: which profile the authors show, the links
         to open, copy and share (LinkRows), public share (with how it is
         public), then the deletions, red and last. -->
    <ActionMenu
      v-if="collection"
      v-slot="{ item }"
      :open="menuOpen"
      :opener="menu"
      :label="isProfile ? '账号操作' : '动态操作'"
      @cancel="menuOpen = false"
    >
      <template v-if="profileChanged">
        <button
          type="button"
          class="action"
          v-bind="item"
          @click="choose(() => (captured = !captured))"
        >
          {{ captured ? '显示最新资料' : '显示抓取时资料' }}
        </button>
        <hr class="separator" />
      </template>
      <LinkRows
        :collection="collection"
        :open="menuOpen"
        :item="item"
        detail
        @chose="menuOpen = false"
      />
      <hr v-if="shareable || deletable" class="separator" />
      <template v-if="shareable">
        <button
          type="button"
          class="action"
          v-bind="item"
          @click="choose(() => (sharing = true))"
        >
          公开分享<small
            v-if="exposureText"
            class="menu-hint text-subtle font-normal block text-13"
            >{{ exposureText }}</small
          >
        </button>
        <hr v-if="deletable" class="separator" />
      </template>
      <button
        v-if="deletable && removable"
        type="button"
        class="action destructive"
        v-bind="item"
        :disabled="busy"
        @click="choose(removeAll)"
      >
        删除这条动态的所有媒体
      </button>
      <button
        v-if="deletable && isProfile"
        type="button"
        class="action destructive"
        v-bind="item"
        :disabled="busy || !!videoRemoval.running.value"
        @click="choose(() => (videoSheet = true))"
      >
        {{
          videoRemoval.running.value
            ? videoProgress
              ? `正在删除视频（${videoProgress}）`
              : '正在删除视频…'
            : '删除所有视频'
        }}
      </button>
      <button
        v-if="deletable"
        type="button"
        class="action destructive"
        v-bind="item"
        :disabled="busy"
        @click="choose(() => (confirmDelete = true))"
      >
        删除这条收藏
      </button>
    </ActionMenu>
    <ProfileCollections
      v-if="isProfile"
      :id="id"
      :revision-id="latestRevision"
      :platform="
        platformIdOf(
          collection?.graph?.entities.find(
            (entity) => entity.key === collection?.graph?.root,
          )?.type ?? '',
        ) || DEFAULT_PLATFORM
      "
      :members-version="membersVersion"
      :show-sensitive="showSensitive"
      :reposted-by="profileName"
      :older="older && updatable"
      :older-busy="busy || updating || !available"
      @older="update({ older: true })"
      @deleted="(ids, withPosts) => emit('removed', ids, withPosts)"
    />
    <UpdateSheet
      v-if="updatable"
      :open="updateSheet"
      :target="{ target: 'collection', id }"
      :label="isProfile ? handle : undefined"
      @started="updateStarted"
      @cancel="updateSheet = false"
    />
    <WatchSheet
      v-if="updatable && isProfile"
      :open="watchSheet"
      :target="{ target: 'collection', id }"
      :label="handle"
      @changed="watchChanged"
      @navigate="watchSheet = false"
      @cancel="watchSheet = false"
    />
    <ShareSheet
      v-if="shareable"
      :id="id"
      :open="sharing"
      target="collection"
      :title="isProfile ? '公开分享这个账号' : '公开分享这条收藏'"
      @changed="loadExposure"
      @cancel="sharing = false"
    />
    <MediaRemovalSheet
      v-if="deletable"
      :open="!!removal"
      :target="removal?.target ?? { ids: [id] }"
      :title="removal?.title ?? ''"
      @removed="removed"
      @cancel="removal = undefined"
    />
    <VideoRemovalSheet
      v-if="deletable && isProfile"
      :id="id"
      :open="videoSheet"
      @started="videoRemovalStarted"
      @cancel="videoSheet = false"
    />
    <DeleteSheet
      v-if="deletable"
      :open="confirmDelete"
      :ids="[id]"
      :title="isProfile ? '删除这个账号？' : '删除这条收藏？'"
      @deleted="(withPosts) => emit('deleted', id, withPosts)"
      @cancel="confirmDelete = false"
    />
  </template>
</template>
