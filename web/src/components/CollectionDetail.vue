<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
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
import { useCopyLink } from '../composables/useCopyLink'
import { toast, toastFailure } from '../composables/useToast'
import { useVideoRemoval } from '../composables/useVideoRemoval'
import { useWatch } from '../composables/useWatch'
import { SIDEBAR, useMedia } from '../layout'
import {
  mediaRemovals,
  mediaRemoved,
  withRemovedMedia,
} from '../media-removals'
import { incomingTitle, relationCards } from '../post-relations'
import { isRemoved, present } from '../presentation'
import { accountKey, relationQuery, type Rel } from '../relation-filter'
import { isProfileEntity } from '../relations'
import { collectionRoute, shareSlug } from '../share'
import { rememberKind } from '../titles'
import { can } from '../user'
import CollectionAnnotations from './CollectionAnnotations.vue'
import CollectionPost from './CollectionPost.vue'
import DeleteSheet from './DeleteSheet.vue'
import MediaRemovalSheet from './MediaRemovalSheet.vue'
import PostRelations from './PostRelations.vue'
import ProfileCollections from './ProfileCollections.vue'
import RevisionTimeline from './RevisionTimeline.vue'
import ShareSheet from './ShareSheet.vue'
import ActionMenu from './ui/ActionMenu.vue'
import AppLink from './ui/AppLink.vue'
import CollectionSkeleton from './ui/CollectionSkeleton.vue'
import ListButton from './ui/ListButton.vue'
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
 * The posts and accounts quoting or reposting this post, in a section of
 * their own under it, headed by their counts alone (「3条引用 · 2次转发」).
 */
/** Authors as captured or as last seen: the card's choice, for both. */
const captured = shallowRef(false)
watch(
  () => props.id,
  () => (captured.value = false),
)
const quotedBy = computed(() =>
  collection.value ? incomingTitle(relationCards(collection.value)) : '',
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
/** The card's overflow menu holds copy link, sharing and the deletions: none, no menu. */
const menuShown = computed(
  () => !!link.value || shareable.value || deletable.value,
)
const copyLink = useCopyLink()
/**
 * From 1000px the sidebar beside the page (AsideDetail) holds the update,
 * the follows and the pages of records, so the column keeps the content;
 * narrower, and behind a public link, the page lists them as before.
 */
const sidebarShown = useMedia(SIDEBAR)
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
      (asset) => !asset.purpose && !isRemoved(asset),
    ),
)
function removeAll() {
  removal.value = {
    target: { ids: [props.id] },
    title: '删除此帖所有媒体？',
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
      <p class="banner unavailable" role="status">
        <span>采集服务暂时连不上，现在不能更新。</span
        ><button type="button" class="retry" @click="checkAvailability">
          重试连接
        </button>
      </p>
    </ListSection>
    <ListSection>
      <!-- The collection stays on screen while the timeline fetches a
           point, so what changed between the two reads as a change. -->
      <CollectionPost
        v-model:captured="captured"
        :class="{ fetching: loadingPoint }"
        :collection="collection"
        :saved-at="savedAt"
        :last-captured="lastCaptured"
        :show-sensitive="showSensitive"
        :editable="updatable"
        :facts-aside="sidebarShown"
        @restore="restore"
      >
        <!-- The card's corner at every width: update when no sidebar holds it
             (the owner's), open original (on public pages too), then overflow. -->
        <template #actions>
          <template v-if="updatable && !aside">
            <AppLink
              v-if="updating && record"
              class="card-pill update"
              :to="{ name: 'capture', params: { id: record } }"
              title="更新中，查看进度"
              aria-label="更新中，查看进度"
              ><Spinner label="正在更新" /><span class="label"
                >更新中</span
              ></AppLink
            >
            <!-- Named apart from its label, which a phone hides. -->
            <button
              v-else
              type="button"
              class="card-pill update"
              :aria-label="busy || updating ? '正在更新' : '更新'"
              :title="busy || updating ? '正在更新' : '更新'"
              :disabled="busy || updating || loadingPoint || !available"
              @click="startUpdate"
            >
              <Spinner v-if="busy || updating" label="正在更新" /><svg
                v-else
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v4h4" />
                <path d="M4 13a8 8 0 0 0 14.6 4.5M20 20v-4h-4" />
              </svg>
              <span class="label" aria-hidden="true">{{
                busy || updating ? '正在更新…' : '更新'
              }}</span>
            </button>
          </template>
          <AppLink
            v-if="link"
            class="card-button"
            :href="link"
            aria-label="打开原文"
            title="打开原文"
            ><svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M14 4h6v6M20 4l-9 9" />
              <path
                d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"
              /></svg
          ></AppLink>
          <button
            v-if="menuShown"
            type="button"
            class="card-button"
            aria-label="更多操作"
            title="更多操作"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            @click="openMenu"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5.5" cy="12" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="18.5" cy="12" r="1.6" />
            </svg>
          </button>
        </template>
      </CollectionPost>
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
      <dl class="follows">
        <div v-for="row in followRows" :key="row.rel">
          <dt>{{ row.label }}</dt>
          <dd>
            <!-- The whole tile is the link; see .follow-link::after. -->
            <AppLink
              v-if="followLinks"
              :to="followLinks[row.rel]"
              class="follow-link"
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
        <ListButton
          v-if="record && !updating"
          label="查看进度"
          chevron
          :to="{ name: 'capture', params: { id: record } }"
        />
        <ListButton
          v-if="isProfile"
          label="定期更新"
          :hint="watchHint"
          :trailing="watchTrailing"
          chevron
          @select="watchSheet = true"
        />
        <ListButton
          v-if="!available"
          label="重试连接采集服务"
          @select="checkAvailability"
        />
      </ListSection>
      <ListSection v-if="history || follows">
        <ListButton
          v-if="history"
          :label="isProfile ? '历史' : '统计趋势'"
          chevron
          :to="collectionRoute(id, history)"
        />
        <ListButton
          v-if="follows"
          label="关系图谱"
          chevron
          :to="collectionRoute(id, 'graph')"
        />
      </ListSection>
    </template>
    <!-- The reader's own notes, folded. -->
    <ListSection v-if="annotatable">
      <CollectionAnnotations
        :id="id"
        :key="id"
        @saved="emit('annotationsSaved')"
      />
    </ListSection>
    <!-- The card's overflow menu: copy link (the original's), public share (with how it is
         public), then the deletions, red and last. -->
    <ActionMenu
      v-if="menuShown"
      v-slot="{ item }"
      :open="menuOpen"
      :opener="menu"
      :label="isProfile ? '账号操作' : '帖子操作'"
      @cancel="menuOpen = false"
    >
      <button
        v-if="link"
        type="button"
        class="action"
        v-bind="item"
        @click="choose(() => void copyLink(link!))"
      >
        复制链接
      </button>
      <hr v-if="link && !shareable && deletable" class="separator" />
      <template v-if="shareable">
        <button
          type="button"
          class="action"
          v-bind="item"
          @click="choose(() => (sharing = true))"
        >
          公开分享<small v-if="exposureText" class="menu-hint">{{
            exposureText
          }}</small>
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
        删除此帖所有媒体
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
        collection?.graph?.entities.find(
          (entity) => entity.key === collection?.graph?.root,
        )?.type === 'instagram.profile'
          ? 'instagram'
          : 'x'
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

<style scoped>
.follows {
  display: flex;
  margin: 0;
  padding: 12px var(--inset);
}
.follows div {
  position: relative;
  flex: 1;
  text-align: center;
}
.follow-link {
  color: var(--link);
  text-decoration: none;
}
.follow-link::after {
  content: '';
  position: absolute;
  inset: 0;
}
.follows dt {
  font-size: 13px;
  color: var(--subtle);
}
.follows dd {
  margin: 2px 0 0;
  font-size: 17px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.banner {
  margin: 0;
  padding: 14px var(--inset);
  border-radius: var(--radius);
  background: var(--card);
  box-shadow: 0 0 0 1px var(--card-edge);
  font-size: 15px;
  line-height: 1.5;
}
/* Only while the capture service is out of reach, over the card. */
.unavailable {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 12px var(--inset);
  color: var(--subtle);
  font-size: 14px;
}
.retry {
  flex: none;
  padding: 6px 14px;
  border: 1px solid var(--separator);
  border-radius: 999px;
  color: var(--link);
  font-size: 14px;
  font-weight: 600;
}
.retry:active {
  background: var(--fill);
}
@media (hover: hover) {
  .retry:hover {
    background: var(--fill);
  }
}
/* The card's corner, as X has its buttons beside a post or a profile. */
.card-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: 999px;
  background: var(--primary-fill);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
}
@media (hover: hover) {
  .card-pill:hover:not(:disabled) {
    background: color-mix(in srgb, var(--primary-fill) 88%, #000);
  }
}
a.card-pill {
  border: 1px solid var(--separator);
  background: var(--card);
  color: var(--link);
}
/* On a phone the corner's update button is a round icon like open original beside it, so
   the name keeps the room to stay on one line. */
@media (max-width: 699.98px) {
  .card-pill.update {
    justify-content: center;
    width: 34px;
    padding: 0;
    border: 1px solid var(--separator);
    background: var(--card);
    color: var(--text);
  }
  .card-pill.update:active:not(:disabled) {
    background: var(--fill);
  }
  @media (hover: hover) {
    .card-pill.update:hover:not(:disabled) {
      background: var(--fill);
    }
  }
  a.card-pill.update {
    color: var(--link);
  }
  .card-pill.update .label {
    display: none;
  }
}
.menu-hint {
  display: block;
  font-size: 13px;
  font-weight: 400;
  color: var(--subtle);
}
.card-button {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--separator);
  border-radius: 50%;
  background: var(--card);
  color: var(--text);
}
.card-button:active {
  background: var(--fill);
}
@media (hover: hover) {
  .card-button:hover {
    background: var(--fill);
  }
}
.fetching {
  opacity: 0.6;
  transition: opacity 0.2s ease 0.1s;
}
</style>
