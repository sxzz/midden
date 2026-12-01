<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { previewURL, type Asset, type Collection } from '../api'
import {
  isRemoved,
  isRestoring,
  present,
  restoreLabel,
  sourceStateNotice,
  storageSize,
  warningList,
} from '../presentation'
import { richContext, richText } from '../rich-text'
import { collectionHref } from '../share'
import { longTime } from '../time'
import MediaGallery from './MediaGallery.vue'
import MediaViewer from './MediaViewer.vue'
import PhotoTags from './PhotoTags.vue'
import PostRelations from './PostRelations.vue'
import AppLink from './ui/AppLink.vue'
import LoadingImage from './ui/LoadingImage.vue'
import LockIcon from './ui/LockIcon.vue'
import RichText from './ui/RichText.vue'
import TimeText from './ui/TimeText.vue'
import VerifiedBadge from './ui/VerifiedBadge.vue'
const props = defineProps<{
  collection: Collection
  /** When the viewer already knows it, so revisions never drop the date. */
  savedAt?: string
  /**
   * When it was last captured successfully: the newest capture's time, not
   * the shown revision's, since a capture that changed nothing makes none.
   */
  lastCaptured?: string
  showSensitive?: boolean
  /** The owner's page: removed media can be restored. */
  editable?: boolean
  /**
   * A point of a profile's history: only what can change between points,
   * none of the record's own facts (saved at, UID, UUID, size), the source's
   * current state or the capture's warnings.
   */
  history?: boolean
  /**
   * The sidebar beside the page lists the record's facts (published at, saved at,
   * UID, UUID, size), so the card leaves them out (AsideDetail).
   */
  factsAside?: boolean
}>()
const emit = defineEmits<{ restore: [asset: Asset] }>()
// Authors read as their newest profile unless asked for the captured one.
// The page may hold the choice (v-model), so the posts and accounts quoting
// or reposting it below the card follow it too.
const captured = defineModel<boolean>('captured', { default: false })
const view = computed(() =>
  present(props.collection, { captured: captured.value }),
)
const notice = computed(() =>
  props.history ? '' : sourceStateNotice(props.collection),
)
const bodyParts = computed(() =>
  richText(view.value.body, richContext(props.collection)),
)
/** "Saved at" and "last captured" belong with the other timestamps, right
    after the source's own publication date, rather than in a separate
    footnote. */
const details = computed(() => {
  if (props.history || props.factsAside) return []
  const list = [...view.value.details]
  if (props.collection.storage_bytes !== undefined)
    list.push({
      key: 'storage',
      label: '占用',
      value: storageSize(props.collection.storage_bytes),
    })
  const savedAt = props.savedAt || props.collection.saved_at
  const times = [
    { key: 'saved', label: '保存于', datetime: savedAt },
    { key: 'captured', label: '最后抓取', datetime: props.lastCaptured },
  ].flatMap((time) => {
    const value = longTime(time.datetime)
    return value && !list.some((detail) => detail.key === time.key)
      ? [{ ...time, value }]
      : []
  })
  const published = list.findIndex((detail) => detail.key === 'published')
  list.splice(published + 1, 0, ...times)
  return list
})
const previewAvatar = shallowRef(false)
const avatarAssets = computed(() =>
  view.value.avatar && (!view.value.avatar.sensitive || props.showSensitive)
    ? [view.value.avatar]
    : [],
)
/** Only an avatar saved here opens in the viewer; a remote one just shows. */
const viewable = computed(() => avatarAssets.value[0]?.state === 'ready')
watch(avatarAssets, () => {
  previewAvatar.value = false
})
// The banner follows the avatar's rules: a sensitive one is left out until
// sensitive media is shown, and only one saved here opens in the viewer.
// Without one there is no band at all: an empty grey slab 3:1 tall says
// nothing and pushes the bio down, so the header stays as a post's.
const previewBanner = shallowRef(false)
const bannerAssets = computed(() =>
  view.value.banner && (!view.value.banner.sensitive || props.showSensitive)
    ? [view.value.banner]
    : [],
)
const bannerViewable = computed(() => bannerAssets.value[0]?.state === 'ready')
/** A removed banner (or one downloading again) keeps its box, as media does. */
const bannerKept = computed(() => {
  const banner = bannerAssets.value[0]
  return banner && (isRemoved(banner) || isRestoring(banner))
    ? banner
    : undefined
})
watch(bannerAssets, () => {
  previewBanner.value = false
})
const warnings = computed(() =>
  props.history ? [] : warningList(props.collection.warnings),
)
</script>

<template>
  <article class="post" :class="{ 'with-cover': bannerAssets.length }">
    <!-- The box keeps the platform's 3:1 before the image arrives. -->
    <div v-if="bannerAssets.length" class="cover">
      <button
        v-if="bannerViewable"
        type="button"
        class="cover-button"
        :aria-label="`查看${view.name}的主页封面`"
        @click="previewBanner = true"
      >
        <LoadingImage
          class="cover-image"
          :src="previewURL(bannerAssets[0]!)"
          alt=""
          loading="eager"
        />
      </button>
      <div v-else-if="bannerKept" class="cover-kept">
        <LoadingImage
          v-if="bannerKept.thumbnail_url"
          class="cover-image"
          :src="bannerKept.thumbnail_url"
          alt=""
          loading="eager"
        />
        <span v-if="isRestoring(bannerKept)" class="cover-label" role="status"
          >下载中</span
        >
        <span v-else class="cover-label">
          已移除
          <button
            v-if="editable"
            type="button"
            class="cover-restore"
            @click="emit('restore', bannerKept)"
          >
            {{ restoreLabel(bannerKept) }}
          </button>
        </span>
      </div>
      <LoadingImage
        v-else
        class="cover-image"
        :src="previewURL(bannerAssets[0]!)"
        alt=""
        loading="eager"
      />
    </div>
    <header class="author">
      <AppLink
        v-if="view.bio === undefined && view.profileHref"
        :href="view.profileHref"
        class="avatar"
        :aria-label="`查看${view.name}的主页`"
        ><LoadingImage
          v-if="avatarAssets.length"
          class="avatar"
          :src="previewURL(avatarAssets[0]!)"
          alt=""
        /><span v-else class="avatar initials" :lang="view.nameLang">{{
          view.name.slice(0, 1)
        }}</span></AppLink
      >
      <button
        v-else-if="viewable && view.bio !== undefined"
        type="button"
        class="avatar avatar-button"
        :aria-label="`查看${view.name}的头像`"
        @click="previewAvatar = true"
      >
        <LoadingImage
          class="avatar"
          :src="previewURL(avatarAssets[0]!)"
          alt=""
        /></button
      ><LoadingImage
        v-else-if="avatarAssets.length"
        class="avatar"
        :src="previewURL(avatarAssets[0]!)"
        alt=""
      /><span
        v-else
        class="avatar initials"
        aria-hidden="true"
        :lang="view.nameLang"
        >{{ view.name.slice(0, 1) }}</span
      >
      <a
        v-if="view.profileCollectionId"
        class="identity profile-link"
        :href="collectionHref(view.profileCollectionId)"
      >
        <strong class="name" :lang="view.nameLang"
          ><span class="name-text">{{ view.name }}</span
          ><VerifiedBadge
            v-if="view.verification"
            :kind="view.verification" /><LockIcon
            v-if="view.locked"
            class="lock"
        /></strong>
        <small v-if="view.handle" class="handle">@{{ view.handle }}</small>
      </a>
      <div v-else class="identity">
        <strong class="name" :lang="view.nameLang"
          ><span class="name-text">{{ view.name }}</span
          ><VerifiedBadge
            v-if="view.verification"
            :kind="view.verification" /><LockIcon
            v-if="view.locked"
            class="lock"
        /></strong>
        <small v-if="view.handle" class="handle">@{{ view.handle }}</small>
      </div>
      <button
        v-if="view.profileChanged"
        type="button"
        class="profile-version"
        :aria-pressed="captured"
        @click="captured = !captured"
      >
        {{ captured ? '最新资料' : '抓取时资料' }}
      </button>
      <!-- The page's buttons for it, in the card's top right corner. -->
      <div v-if="$slots.actions" class="card-actions">
        <slot name="actions" />
      </div>
    </header>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="view.body" class="body" :lang="view.lang">
      <RichText :parts="bodyParts" />
    </p>
    <MediaGallery
      :assets="collection.assets || []"
      :collection="collection"
      :show-sensitive="showSensitive"
    />
    <PhotoTags :collection="collection" />
    <PostRelations
      :collection="collection"
      :captured="captured"
      :show-sensitive="showSensitive"
    />
    <p v-for="warning in warnings" :key="warning" class="warning">
      {{ warning }}
    </p>
    <footer v-if="view.stats || details.length" class="record">
      <dl v-if="view.stats" class="stats" :aria-label="view.stats.label">
        <div v-for="stat in view.stats.items" :key="stat.label" class="stat">
          <dt>{{ stat.label }}</dt>
          <dd>{{ stat.value }}</dd>
        </div>
      </dl>
      <p v-if="details.length" class="details">
        <span
          v-for="detail in details"
          :key="detail.key"
          class="detail"
          :class="{ identifier: detail.key === 'uid' || detail.key === 'uuid' }"
          ><span v-if="detail.label" class="label">{{ detail.label }}</span
          ><TimeText
            v-if="detail.datetime"
            :at="detail.datetime"
            form="long"
          /><span v-else :class="{ uuid: detail.key === 'uuid' }">{{
            detail.value
          }}</span></span
        >
      </p>
    </footer>
    <MediaViewer
      v-if="previewAvatar && avatarAssets.length"
      :assets="avatarAssets"
      :initial-id="avatarAssets[0]!.id"
      :collection-id="view.profileCollectionId"
      @close="previewAvatar = false"
    />
    <MediaViewer
      v-if="previewBanner && bannerAssets.length"
      :assets="bannerAssets"
      :initial-id="bannerAssets[0]!.id"
      @close="previewBanner = false"
    />
  </article>
</template>

<style scoped>
.post {
  padding: 14px var(--inset) 16px;
}
.author {
  display: flex;
  gap: 12px;
  align-items: center;
}
.avatar {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: 50%;
  object-fit: cover;
  background: var(--fill);
}
.avatar-button {
  padding: 0;
}
/* The banner runs edge to edge over the card's padding, and the avatar
   sits half on it, ringed in the card's colour, with the name below. */
.with-cover {
  padding-top: 0;
}
.cover {
  margin: 0 calc(-1 * var(--inset));
  aspect-ratio: 3 / 1;
  background: var(--fill);
}
.cover-button {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
}
.cover-button:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: -2px;
}
/* A removed banner: its kept thumbnail, dimmed under a small label. */
.cover-kept {
  position: relative;
  display: grid;
  place-items: center;
  height: 100%;
}
.cover-kept .cover-image {
  position: absolute;
  inset: 0;
  opacity: 0.45;
}
.cover-label {
  position: relative;
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 10px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 13px;
}
.cover-restore {
  padding: 0;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
}
.image-shell.cover-image {
  width: 100%;
  height: 100%;
  min-height: 0;
  border-radius: 0;
  object-fit: cover;
}
.with-cover .author {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}
.card-actions {
  display: flex;
  flex: none;
  gap: 8px;
  margin-left: auto;
}
/* Under the banner, across from the avatar, as X places them. */
.with-cover .author {
  position: relative;
}
.with-cover .card-actions {
  position: absolute;
  top: 10px;
  right: 0;
}
.with-cover .avatar {
  width: 72px;
  height: 72px;
}
.with-cover .author > .avatar {
  position: relative;
  margin-top: -36px;
  box-shadow: 0 0 0 3px var(--card);
}
.with-cover .avatar.initials {
  font-size: 28px;
}
.avatar-button:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 3px;
}
.image-shell.avatar {
  min-height: 0;
}
.initials {
  display: grid;
  place-items: center;
  font-size: 18px;
  font-weight: 600;
  color: var(--link);
}
.identity {
  min-width: 0;
  flex: 1;
}
/* One line, cut short beside the card's buttons; the lock stays. */
.name {
  display: flex;
  align-items: center;
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
}
.name-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lock {
  flex: none;
  margin-left: 3px;
}
.handle {
  display: block;
  overflow: hidden;
  font-size: 13px;
  color: var(--subtle);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.profile-link {
  color: inherit;
  text-decoration: none;
}
.profile-link:active .name {
  color: var(--link);
}
@media (hover: hover) {
  .profile-link:hover .name {
    color: var(--link);
  }
}
.profile-link:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 4px;
  border-radius: 4px;
}
.body {
  margin: 12px 0 0;
  font-size: 16px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* Shown right under the author, before content that is no longer online. */
.notice {
  margin: 10px 0 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--destructive);
}
.profile-version {
  flex-shrink: 0;
  padding: 0;
  font-size: 13px;
  color: var(--link);
}
.warning {
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--subtle);
}
/* What the source recorded, kept under the post behind a hairline. */
.record {
  margin-top: 14px;
  padding-top: 11px;
  border-top: 1px solid var(--separator);
}
/* Wrap whole statistics into new rows, never split a number. */
.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 12px;
  margin: 0;
}
/* Counts and timeline are two layers, so separate them when both are here. */
.stats:not(:last-child) {
  margin-bottom: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--separator);
}
/* Count above, label below: the number is what the reader scans for. */
.stat {
  display: flex;
  flex-direction: column-reverse;
  gap: 2px;
  flex: 1 0 88px;
}
.stat dt {
  font-size: 12px;
  line-height: 1.3;
  color: var(--subtle);
  overflow-wrap: anywhere;
}
.stat dd {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
@container app (width <= 22.5em) {
  .stat dd {
    font-size: 16px;
  }
}
.details {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--subtle);
}
/* One fact per line: fixed label column on the left, value on the right,
   as wide as the longest label (「最后抓取」, four characters at 13px). */
.detail {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  column-gap: 8px;
  align-items: baseline;
}
.detail.identifier {
  font-size: 12px;
}
.detail > :last-child {
  grid-column: 2;
  min-width: 0;
  overflow-wrap: anywhere;
}
.uuid {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.detail time {
  font-variant-numeric: tabular-nums;
}
</style>
