<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { previewURL, type Asset, type Collection } from '../api'
import { articleOf, mediaBesideArticle, withoutArticleLink } from '../article'
import { linkedAccount } from '../linked-account'
import { platform } from '../platforms'
import { pollOf } from '../poll'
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
import { galleryAssets } from '../telegram'
import { longTime } from '../time'
import ArticleBody from './ArticleBody.vue'
import ExternalCard from './ExternalCard.vue'
import MediaGallery from './MediaGallery.vue'
import MediaViewer from './MediaViewer.vue'
import PhotoTags from './PhotoTags.vue'
import PostAttachments from './PostAttachments.vue'
import PostOrigin from './PostOrigin.vue'
import PostPoll from './PostPoll.vue'
import PostRelations from './PostRelations.vue'
import AppLink from './ui/AppLink.vue'
import LoadingImage from './ui/LoadingImage.vue'
import LockIcon from './ui/LockIcon.vue'
import PlatformIcon from './ui/PlatformIcon.vue'
import RichText from './ui/RichText.vue'
import TimeText from './ui/TimeText.vue'
import VerifiedBadge from './ui/VerifiedBadge.vue'
import UnavailableMedia from './UnavailableMedia.vue'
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
  /**
   * Authors as captured rather than as last seen: the page's choice (its
   * menu), so the posts and accounts quoting or reposting it follow it too.
   */
  captured?: boolean
  /**
   * Its author's thread goes on above it (PostThread): a line joins its
   * avatar to the post before.
   */
  threadAbove?: boolean
}>()
const emit = defineEmits<{ restore: [asset: Asset] }>()
const view = computed(() =>
  present(props.collection, { captured: props.captured }),
)
const notice = computed(() =>
  props.history ? '' : sourceStateNotice(props.collection),
)
// An article is read in place of the post's body, which mostly is only
// the article's link; what else the post says stays above it.
const hasArticle = computed(() => !!articleOf(props.collection))
const body = computed(() =>
  hasArticle.value ? withoutArticleLink(view.value.body) : view.value.body,
)
const bodyParts = computed(() =>
  richText(body.value, richContext(props.collection)),
)
// The article shows its own images; the grid keeps the rest.
const media = computed(() => mediaBesideArticle(props.collection))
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
// The banner runs edge to edge over the card's padding, and the avatar sits
// half on it, ringed in the card's colour, with the name below.
const covered = computed(() => bannerAssets.value.length > 0)
const COVER_IMAGE = 'size-full !min-h-0 !rounded-none object-cover'
const avatarClass = computed(() => [
  'avatar shrink-0 rounded-full bg-fill object-cover',
  covered.value ? 'size-18' : 'size-11',
])
// The avatar of the header itself, not the image inside its link.
const avatarOwn = computed(() => [
  ...avatarClass.value,
  covered.value && 'relative -mt-9 shadow-[0_0_0_0.1875rem_var(--card)]',
])
const initialsClass = computed(() => [
  avatarOwn.value,
  'initials grid place-items-center font-semibold text-link',
  covered.value ? 'text-28' : 'text-18',
])
// One line, cut short beside the card's buttons; the lock stays.
const NAME =
  'name min-w-0 flex items-center text-16 font-semibold group-active:text-link group-hover:text-link'
// The handle gives up room to its platform's logo after it, which stays.
const HANDLE = 'handle flex min-w-0 items-center text-13 text-subtle'
const AFTER_HANDLE = 'ml-[0.25em] flex-none'
// Without a handle the platform follows the name, in the handle's size.
const NAME_PLATFORM = 'ml-1 flex-none text-13 font-normal text-subtle'
// A profile's line under its name: its platform's logo, named for a screen
// reader, and its handle, linking to it on the platform. No words for the
// kind of account, so it stays one line beside the card's buttons; a handle
// too long still wraps rather than being cut off.
const ACCOUNT_LINE =
  '-mx-1 block w-fit max-w-[calc(100%+0.5rem)] rounded-sm px-1 text-13 text-link no-underline [overflow-wrap:anywhere]'
const platformInfo = computed(() =>
  view.value.platform ? platform(view.value.platform) : undefined,
)
// Without a handle the platform's name is the text, and the logo says
// nothing more.
const accountLine = computed(() =>
  view.value.handle ? `@${view.value.handle}` : platformInfo.value?.name,
)
/** The same person's account on another platform, under the profile's own. */
const linked = computed(() =>
  props.history ? undefined : linkedAccount(props.collection),
)
const warnings = computed(() =>
  props.history ? [] : warningList(props.collection.warnings),
)
</script>

<template>
  <article
    class="post px-inset pb-4"
    :class="[
      covered ? 'with-cover pt-0' : 'pt-3.5',
      threadAbove &&
        !covered &&
        'relative before:(content-empty absolute left-[calc(var(--inset)+1.3125rem)] top-0 h-[0.625rem] w-0.5 bg-separator)',
    ]"
  >
    <!-- The box keeps the platform's 3:1 before the image arrives. -->
    <div v-if="covered" class="cover bg-fill aspect-3 -mx-inset">
      <button
        v-if="bannerViewable"
        type="button"
        class="cover-button p-0 size-full block focus-visible:outline-offset--2"
        :aria-label="`查看${view.name}的主页封面`"
        @click="previewBanner = true"
      >
        <LoadingImage
          :class="COVER_IMAGE"
          :src="previewURL(bannerAssets[0]!)"
          alt=""
          loading="eager"
        />
      </button>
      <div
        v-else-if="bannerKept"
        class="cover-kept grid h-full place-items-center relative"
      >
        <LoadingImage
          v-if="bannerKept.thumbnail_url"
          :class="[COVER_IMAGE, '!absolute inset-0 opacity-45']"
          :src="bannerKept.thumbnail_url"
          alt=""
          loading="eager"
        />
        <span
          v-if="isRestoring(bannerKept)"
          class="cover-label text-white px-2.5 py-1 rounded-xl bg-black/60 flex gap-2 items-center relative text-13"
          role="status"
          >下载中</span
        >
        <span
          v-else
          class="cover-label text-white px-2.5 py-1 rounded-xl bg-black/60 flex gap-2 items-center relative text-13"
        >
          已移除
          <button
            v-if="editable"
            type="button"
            class="text-white font-semibold p-0 text-13"
            @click="emit('restore', bannerKept)"
          >
            {{ restoreLabel(bannerKept) }}
          </button>
        </span>
      </div>
      <LoadingImage
        v-else
        :class="COVER_IMAGE"
        :src="previewURL(bannerAssets[0]!)"
        alt=""
        loading="eager"
      />
    </div>
    <header
      class="author flex"
      :class="
        covered ? 'relative flex-col items-stretch gap-2' : 'items-center gap-3'
      "
    >
      <AppLink
        v-if="view.bio === undefined && view.profileHref"
        :href="view.profileHref"
        :class="avatarOwn"
        :aria-label="`查看${view.name}的主页`"
        ><LoadingImage
          v-if="avatarAssets.length"
          class="!rounded-full !min-h-0"
          :class="avatarClass"
          :src="previewURL(avatarAssets[0]!)"
          alt=""
        /><span v-else :class="initialsClass" :lang="view.nameLang">{{
          view.name.slice(0, 1)
        }}</span></AppLink
      >
      <button
        v-else-if="viewable && view.bio !== undefined"
        type="button"
        class="focus-visible:outline-offset-3"
        :class="avatarOwn"
        :aria-label="`查看${view.name}的头像`"
        @click="previewAvatar = true"
      >
        <LoadingImage
          class="!rounded-full !min-h-0"
          :class="avatarClass"
          :src="previewURL(avatarAssets[0]!)"
          alt=""
        /></button
      ><LoadingImage
        v-else-if="avatarAssets.length"
        class="!rounded-full !min-h-0"
        :class="avatarOwn"
        :src="previewURL(avatarAssets[0]!)"
        alt=""
      /><span
        v-else
        :class="initialsClass"
        aria-hidden="true"
        :lang="view.nameLang"
        >{{ view.name.slice(0, 1) }}</span
      >
      <a
        v-if="view.profileCollectionId"
        class="identity profile-link group text-inherit no-underline flex-1 min-w-0 focus-visible:(outline-offset-4 rounded-sm)"
        :href="collectionHref(view.profileCollectionId)"
      >
        <strong :class="NAME" :lang="view.nameLang"
          ><span class="name-text min-w-0 truncate">{{ view.name }}</span
          ><VerifiedBadge
            v-if="view.verification"
            :kind="view.verification" /><LockIcon
            v-if="view.locked"
            class="lock ml-0.75 flex-none" /><PlatformIcon
            v-if="!view.handle"
            :type="view.platform"
            :class="NAME_PLATFORM"
        /></strong>
        <small v-if="view.handle" :class="HANDLE"
          ><span class="min-w-0 truncate">@{{ view.handle }}</span
          ><PlatformIcon :type="view.platform" :class="AFTER_HANDLE"
        /></small>
      </a>
      <div v-else class="identity flex-1 min-w-0">
        <strong :class="NAME" :lang="view.nameLang"
          ><span class="name-text min-w-0 truncate">{{ view.name }}</span
          ><VerifiedBadge
            v-if="view.verification"
            :kind="view.verification" /><LockIcon
            v-if="view.locked"
            class="lock ml-0.75 flex-none" /><PlatformIcon
            v-if="!view.handle && view.bio === undefined"
            :type="view.platform"
            :class="NAME_PLATFORM"
        /></strong>
        <!-- A profile says where it is, as a link to it there. -->
        <template v-if="view.bio !== undefined && platformInfo">
          <AppLink
            v-if="view.platformURL"
            :class="[ACCOUNT_LINE, 'pressable']"
            :href="view.platformURL"
            ><PlatformIcon
              :type="view.platform"
              class="text-subtle mr-1"
              :aria-hidden="view.handle ? undefined : 'true'"
            />{{ accountLine
            }}<span class="ml-1" aria-hidden="true">↗</span></AppLink
          >
          <span v-else :class="[ACCOUNT_LINE, 'text-subtle']"
            ><PlatformIcon
              :type="view.platform"
              class="mr-1"
              :aria-hidden="view.handle ? undefined : 'true'"
            />{{ accountLine }}</span
          >
          <AppLink
            v-if="linked"
            :class="[ACCOUNT_LINE, 'linked-account pressable mt-0.5']"
            :href="linked.href"
            ><PlatformIcon
              :type="linked.type"
              class="text-subtle mr-1"
              aria-hidden="true"
            />{{ linked.label }} {{ linked.handle
            }}<span v-if="linked.external" class="ml-1" aria-hidden="true"
              >↗</span
            ></AppLink
          >
        </template>
        <small v-else-if="view.handle" :class="HANDLE"
          ><span class="min-w-0 truncate">@{{ view.handle }}</span
          ><PlatformIcon :type="view.platform" :class="AFTER_HANDLE"
        /></small>
      </div>
      <!-- The page's buttons for it, in the card's top right corner. -->
      <div
        v-if="$slots.actions"
        class="card-actions ml-auto flex flex-none gap-2"
        :class="covered && 'absolute right-0 top-2.5'"
      >
        <slot name="actions" />
      </div>
    </header>
    <p
      v-if="notice"
      class="notice text-destructive font-semibold mx-0 mb-0 mt-2.5 text-13"
      role="status"
    >
      {{ notice }}
    </p>
    <PostOrigin :collection="collection" />
    <PostRelations
      :collection="collection"
      :captured="captured"
      :show-sensitive="showSensitive"
      replied
    />
    <p
      v-if="body"
      class="body leading-[1.6] mx-0 mb-0 mt-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-16"
      :lang="view.lang"
    >
      <RichText :parts="bodyParts" />
    </p>
    <ArticleBody
      v-if="hasArticle"
      :collection="collection"
      :show-sensitive="showSensitive"
      :captured="captured"
      :lang="view.lang"
    />
    <MediaGallery
      :assets="galleryAssets(media)"
      :collection="collection"
      :show-sensitive="showSensitive"
    />
    <UnavailableMedia :assets="media" reasons />
    <ExternalCard :collection="collection" :show-sensitive="showSensitive" />
    <PostAttachments :collection="collection" />
    <PhotoTags :collection="collection" />
    <PostPoll :poll="pollOf(collection)" />
    <PostRelations
      :collection="collection"
      :captured="captured"
      :show-sensitive="showSensitive"
    />
    <p
      v-for="warning in warnings"
      :key="warning"
      class="warning text-subtle leading-[1.5] mx-0 mb-0 mt-2.5 text-13"
    >
      {{ warning }}
    </p>
    <footer
      v-if="view.stats || details.length"
      class="record mt-3.5 pt-2.75 border-t border-separator border-t-solid"
    >
      <dl
        v-if="view.stats"
        class="stats m-0 flex flex-wrap gap-x-3 gap-y-4 not-last:(mb-3 pb-3 border-b border-separator border-b-solid)"
        :aria-label="view.stats.label"
      >
        <div
          v-for="stat in view.stats.items"
          :key="stat.label"
          class="stat flex flex-[1_0_5.5rem] flex-col-reverse gap-0.5"
        >
          <dt
            class="text-subtle leading-[1.3] [overflow-wrap:anywhere] text-12"
          >
            {{ stat.label }}
          </dt>
          <dd
            class="leading-[1.2] font-semibold m-0 whitespace-nowrap tabular-nums text-18 [@container_app_(width<=22.5em)]:text-16"
          >
            {{ stat.value }}
          </dd>
        </div>
      </dl>
      <p
        v-if="details.length"
        class="details text-subtle leading-[1.6] m-0 text-13"
      >
        <span
          v-for="detail in details"
          :key="detail.key"
          class="detail gap-x-2 grid grid-cols-[3.25rem_minmax(0,1fr)] items-baseline [&>:last-child]:(col-[2] min-w-0 [overflow-wrap:anywhere]) [&_time]:tabular-nums"
          :class="
            detail.key === 'uid' || detail.key === 'uuid' ? 'text-12' : ''
          "
          ><span v-if="detail.label" class="label">{{ detail.label }}</span
          ><TimeText
            v-if="detail.datetime"
            :at="detail.datetime"
            form="long"
          /><span
            v-else
            :class="
              detail.key === 'uuid' &&
              '[font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace]'
            "
            >{{ detail.value }}</span
          ></span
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
