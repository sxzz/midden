<script setup vapor lang="ts">
import { useResizeObserver } from '@vueuse/core'
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { menuOpener, type MenuOpener } from '../action-menu'
import { previewURL, type Collection } from '../api'
import { useEntryState } from '../entry-state'
import { navigatesHere, openInNewTab } from '../navigation'
import {
  collectionTime,
  present,
  sourceStateNotice,
  storageSize,
} from '../presentation'
import { partsFrom, richContext, richText } from '../rich-text'
import { collectionRoute } from '../share'
import MediaThumbs from './MediaThumbs.vue'
import PhotoTags from './PhotoTags.vue'
import PostRelations from './PostRelations.vue'
import AppLink from './ui/AppLink.vue'
import LoadingImage from './ui/LoadingImage.vue'
import LockIcon from './ui/LockIcon.vue'
import RichText from './ui/RichText.vue'
import TimeText from './ui/TimeText.vue'
import VerifiedBadge from './ui/VerifiedBadge.vue'
const props = defineProps<{
  enlargedMedia?: boolean
  collection: Collection
  showSensitive?: boolean
  sort?: string
  /** Display name of the account this list belongs to, for its reposts. */
  repostedBy?: string
  /** Set while the list is selecting; the row then toggles instead of opening. */
  selected?: boolean
  /** Search terms to mark in the preview. */
  highlight?: string[]
}>()
const emit = defineEmits<{
  toggle: [id: string]
  /** Its ⋯, for the list's one menu (CollectionRowMenu). */
  menu: [collection: Collection, opener: MenuOpener]
}>()
const selectable = computed(() => props.selected !== undefined)
// Captured before the row's own buttons and links, so none of them opens
// anything while the list is selecting.
function select(event: Event) {
  if (!selectable.value) return
  event.preventDefault()
  event.stopPropagation()
  emit('toggle', props.collection.id)
}
const router = useRouter()
/** Where the last press began, to tell a click from a drag. */
let pressedAt = { x: 0, y: 0 }
function press(event: PointerEvent) {
  pressedAt = { x: event.clientX, y: event.clientY }
}
/** Beyond this a press that moved selected text or dragged, not clicked. */
const DRAG = 4
// The media viewer is a dialog inside the row: a tap on its image zooms.
const CONTROLS = 'a, button, input, textarea, select, label, video, dialog'
/**
 * The row opens its collection from anywhere but its own links and buttons,
 * without being a link: its text stays selectable, and a press that moved
 * or left text selected opens nothing. The head is the link itself, for
 * the keyboard and the context menu, and a plain click is passed to it.
 */
function open(event: MouseEvent) {
  if (selectable.value || event.defaultPrevented) return
  if (event.target instanceof Element && event.target.closest(CONTROLS)) return
  if (
    Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > DRAG
  )
    return
  if (getSelection()?.toString().trim()) return
  if (navigatesHere(event))
    (event.currentTarget as HTMLElement)
      .querySelector<HTMLAnchorElement>('a.head')
      ?.click()
  else if (event.button === 1 || event.metaKey || event.ctrlKey)
    openInNewTab(router, collectionRoute(props.collection.id))
}
const view = computed(() => present(props.collection))
// Only a saved `reposted` relation to the list's own account makes this row a
// repost. Whoever wrote the post is never evidence of one.
const reposter = computed(() =>
  props.collection.relation_types?.includes('reposted')
    ? props.repostedBy
    : undefined,
)
// A post previews its own text and a profile its own bio, at most six lines
// of it (.preview) until expanded in place.
const text = computed(() => (view.value.bio ?? view.value.body).trim())
const parts = computed(() =>
  richText(text.value, richContext(props.collection), props.highlight),
)
// Kept by the page of history, so coming back shows what was unfolded.
const expanded = useEntryState(`expanded:${props.collection.id}`, false)
// A search's first match past what six lines show: the preview starts a
// little before it.
const LEAD_CHARS = 100
const LEAD_LINES = 5
const LINE_BREAK = /\n/g
const shown = computed(() => {
  const first = parts.value.find((part) => part.mark)
  if (expanded.value || !first) return parts.value
  const before = text.value.slice(0, first.start)
  return before.length > LEAD_CHARS ||
    (before.match(LINE_BREAK)?.length ?? 0) >= LEAD_LINES
    ? partsFrom(parts.value, first.start - 20)
    : parts.value
})
const preview = useTemplateRef<HTMLElement>('preview')
const clamped = shallowRef(false)
function measure() {
  const el = preview.value
  // Out of the document (its page waits in the page cache) it has no height
  // to tell by: left as it was, or the rows above the reader's place would
  // lose their button and get it back once shown again, moving the page.
  if (el && !el.isConnected) return
  clamped.value = !!el && el.scrollHeight > el.clientHeight + 1
}
useResizeObserver(preview, measure)
watch(shown, measure, { flush: 'post' })
const when = computed(() =>
  props.sort
    ? collectionTime(props.collection, props.sort)
    : props.collection.saved_at || props.collection.observed_at,
)
const meta = computed(() =>
  [
    sourceStateNotice(props.collection),
    // The banner above the post already names the account that reposted it.
    !reposter.value &&
      props.collection.relation_types?.includes('reposted') &&
      '转发',
    props.collection.relation_types?.includes('mentions') && '提及',
  ]
    .filter(Boolean)
    .join(' · '),
)
const storage = computed(() =>
  props.collection.storage_bytes === undefined
    ? ''
    : storageSize(props.collection.storage_bytes),
)
</script>

<template>
  <div
    class="row"
    :class="{ selectable, selected }"
    :role="selectable ? 'checkbox' : undefined"
    :aria-checked="selectable ? selected : undefined"
    :tabindex="selectable ? 0 : undefined"
    @click.capture="select"
    @keydown.space="select"
    @keydown.enter="select"
    @pointerdown="press"
    @click="open"
    @auxclick="open"
  >
    <!-- The repost line is a row of its own across the whole item, so the
         avatar and the name below it stay the original author's. -->
    <span v-if="reposter" class="repost">
      <svg
        class="repost-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <polyline points="17 2 21 6 17 10" />
        <path d="M3 12V10a4 4 0 0 1 4-4h14" />
        <polyline points="7 22 3 18 7 14" />
        <path d="M21 12v2a4 4 0 0 1-4 4H3" />
      </svg>
      <span class="repost-text">{{ reposter }} 已转发</span>
    </span>
    <span class="post">
      <span v-if="selectable" class="check" aria-hidden="true">
        <svg v-if="selected" viewBox="0 0 24 24" width="14" height="14">
          <path
            d="m5 12.5 4.5 4.5L19 7.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
      <AppLink
        :href="view.profileHref"
        class="avatar-link"
        :aria-label="`查看${view.name}的主页`"
        ><LoadingImage
          v-if="view.avatar && (!view.avatar.sensitive || showSensitive)"
          class="avatar"
          :src="previewURL(view.avatar)"
          alt=""
          loading="lazy"
        /><span
          v-else
          class="avatar initials"
          aria-hidden="true"
          :lang="view.nameLang"
          >{{ view.name.slice(0, 1) }}</span
        ></AppLink
      >
      <!-- Not draggable, so a press that moves selects the row's text. -->
      <AppLink
        :to="collectionRoute(collection.id)"
        class="head"
        draggable="false"
      >
        <span class="identity"
          ><strong class="name" :lang="view.nameLang">{{ view.name }}</strong
          ><VerifiedBadge
            v-if="view.verification"
            :kind="view.verification" /><LockIcon
            v-if="view.locked"
            class="lock"
        /></span>
        <span class="byline"
          ><span v-if="view.handle" class="handle">@{{ view.handle }}</span
          ><span class="when"><TimeText :at="when" /></span
          ><span v-if="storage" class="storage">{{ storage }}</span></span
        >
      </AppLink>
      <button
        v-if="!selectable"
        type="button"
        class="more"
        aria-label="更多操作"
        title="更多操作"
        aria-haspopup="menu"
        @click="emit('menu', collection, menuOpener($event))"
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5.5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="18.5" cy="12" r="1.6" />
        </svg>
      </button>
      <span class="content">
        <span
          v-if="text"
          ref="preview"
          class="preview"
          :class="{ expanded }"
          :lang="view.lang"
          ><RichText :parts="shown"
        /></span>
        <button
          v-if="clamped && !expanded"
          type="button"
          class="expand"
          @click="expanded = true"
        >
          展开
        </button>
        <span v-if="meta" class="meta">{{ meta }}</span>
        <!-- The post's own media comes before the post it quotes, as on X. -->
        <MediaThumbs
          :size="enlargedMedia ? 'medium' : 'small'"
          :desktop-size="enlargedMedia ? 'large' : 'medium'"
          :collection-id="collection.id"
          :collection="collection"
          :assets="collection.assets || []"
          :show-sensitive="showSensitive"
        />
        <PhotoTags :collection="collection" />
        <PostRelations
          :collection="collection"
          :show-sensitive="showSensitive"
          compact
        />
      </span>
    </span>
  </div>
</template>

<style scoped>
.avatar-link {
  grid-row: 1 / span 2;
  align-self: start;
  display: block;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
}
.row {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 11px var(--gutter);
  background: none;
  cursor: pointer;
}
.row + .row::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 1px;
  background: var(--separator);
}
/* Under a pointer, a shade lighter than the press below, in either theme;
   only where the device hovers, so it never stays after a tap. A selected
   row shows its check, not a background, so the two never meet. */
@media (hover: hover) {
  .row:hover {
    background: color-mix(in srgb, var(--text) 3%, var(--card));
  }
}
/* Pressed where a click opens the post: its head, text or empty space.
   Its links, buttons, media, quoted post and viewer answer for themselves. */
.row:active:not(
    :has(:is(a:not(.head), button, video, dialog, .quote, .thumbs-group):active)
  ) {
  background: var(--fill);
}
.row.selectable {
  cursor: pointer;
}
.row.selectable:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: -2px;
}
.check {
  display: grid;
  grid-row: 1 / span 2;
  place-items: center;
  align-self: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--subtle);
  color: #fff;
}
.selected .check {
  background: var(--link);
  box-shadow: none;
}

.post {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  grid-template-rows: max-content auto;
  column-gap: 12px;
  align-items: center;
}
.selectable .post {
  grid-template-columns: 22px 40px minmax(0, 1fr) auto;
}
.avatar {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: 50%;
  object-fit: cover;
  background: var(--fill);
}
.image-shell.avatar {
  min-height: 0;
}
.initials {
  display: grid;
  place-items: center;
  font-size: 17px;
  font-weight: 600;
  color: var(--link);
}
.content {
  grid-column: -3 / -1;
  grid-row: 2;
  align-self: start;
  min-width: 0;
}
.content:not(:empty) {
  margin-top: 4px;
}
.repost {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
  font-size: 13px;
  line-height: 1.3;
  color: var(--subtle);
}
.repost-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.preview mark {
  border-radius: 3px;
  background: color-mix(in srgb, var(--link) 22%, transparent);
  color: inherit;
}
.repost-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  column-gap: 6px;
  min-width: 0;
  color: inherit;
  text-decoration: none;
}
.head:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
  border-radius: 4px;
}
/* Beside both lines, centred on them; round. */
.more {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  /* Keep the full hit area without making a single line taller. */
  margin-block: -6px;
  margin-right: -6px;
  padding: 0;
  border-radius: 50%;
  color: var(--subtle);
}
.more:active {
  background: var(--fill);
}
@media (hover: hover) {
  .more:hover {
    background: var(--fill);
  }
}
.more:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 0;
}
.identity {
  display: flex;
  align-items: baseline;
  min-width: 0;
  line-height: 1.3;
}
.name {
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Tucked against the name the way X shows a protected account. */
.lock {
  flex-shrink: 0;
  align-self: center;
  margin-left: 2px;
  font-size: 15px;
}
/* The handle gives up room first: the name identifies the account, and the
   time and the size are short. */
.byline {
  display: flex;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.35;
  color: var(--subtle);
  white-space: nowrap;
}
.handle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.when,
.storage {
  flex-shrink: 0;
}
.byline > * + *::before {
  content: '·';
  margin: 0 5px;
}
/* Six lines hold a full-length tweet on a phone (about 280 Latin or 120
   Chinese characters) and keep a long post from filling the screen. */
.preview {
  text-wrap: pretty;
  display: -webkit-box;
  -webkit-line-clamp: 6;
  line-clamp: 6;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 15px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--text);
}
.preview.expanded {
  display: block;
  overflow: visible;
}
.expand {
  display: block;
  padding: 2px 0;
  font-size: 15px;
  line-height: 1.45;
  color: var(--link);
}
.meta {
  display: block;
  margin-top: 3px;
  font-size: 13px;
  color: var(--subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
