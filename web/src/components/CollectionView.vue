<script setup vapor lang="ts">
import {
  computed,
  onActivated,
  onDeactivated,
  onUnmounted,
  shallowRef,
  useId,
  useSlots,
  watch,
} from 'vue'
import { useRetry } from '../composables/useRetry'
import { useEntryId, useEntryState } from '../entry-state'
import { haptic } from '../haptics'
import {
  contradictionText,
  countsProfiles,
  groupCollections,
  ignoredText,
  listSort,
  listsProfiles,
  searches,
  searchTerms,
} from '../presentation'
import { listPlatform } from '../query'
import { accountKey } from '../relation-filter'
import { isProfileEntity } from '../relations'
import { shareSlug } from '../share'
import { suppressTabBar } from '../tabbar'
import { can } from '../user'
import BatchRefresh from './BatchRefresh.vue'
import CollectionAlbum from './CollectionAlbum.vue'
import CollectionFilters from './CollectionFilters.vue'
import CollectionRow from './CollectionRow.vue'
import CollectionRowMenu from './CollectionRowMenu.vue'
import DeleteSheet from './DeleteSheet.vue'
import CollectionSkeleton from './ui/CollectionSkeleton.vue'
import InfiniteLoader from './ui/InfiniteLoader.vue'
import LibraryLayoutToggle from './ui/LibraryLayoutToggle.vue'
import ListSection from './ui/ListSection.vue'
import LoadError from './ui/LoadError.vue'
import RefreshButton from './ui/RefreshButton.vue'
import type { MenuOpener } from '../action-menu'
import type { Collection, TagChange } from '../api'
import type { Contradiction } from '@midden/shared'
const props = defineProps<{
  items: Collection[]
  showSensitive?: boolean
  query: string
  /** The API query the list and its count were read with, when known. */
  listed?: string
  loading: boolean
  error: string
  next: string
  /** How many the list holds over all its pages, once counted. */
  total?: number
  /** What a list of accounts left out, only posts having it (its count's). */
  ignored?: string[]
  /** Two of its conditions exclude each other: why it is empty. */
  contradiction?: Contradiction
  hideFilters?: boolean
  /** One account's own list: no author or platform to filter by. */
  withinProfile?: boolean
  /** A folder's list, whose filter may hold posts and accounts alike. */
  folder?: boolean
  /** The address query reset returns to: a folder's saved filter. */
  reset?: string
  enlargedMedia?: boolean
  /** Display name of the account this list belongs to, for its reposts. */
  repostedBy?: string
  /** A refresh (`refresh`) is reading the list again. */
  refreshing?: boolean
  /** From 1000px its filters go to the sidebar (CollectionFilters). */
  asideFilters?: boolean
}>()
/** `actions`: more buttons for the toolbar, styled like multi-select. */
const slots = useSlots()
const emit = defineEmits<{
  search: [query: string]
  /** Read the list again as it is, keeping what is shown meanwhile. */
  refresh: []
  more: []
  retry: []
  tagsChanged: [change: TagChange]
  /** Deleted from the selection; `withPosts` when accounts' posts went too. */
  deleted: [ids: string[], withPosts: boolean]
  mediaRemoved: []
}>()
// A list that failed reads again by itself when it may work now: its first
// page, or the page after the last when one failed to come (InfiniteLoader).
useRetry(
  () => !!props.error && !props.loading,
  () => (props.items.length ? emit('more') : emit('retry')),
)
// A public link has no selection; its filters leave out the owner's tags.
const shared = computed(() => !!shareSlug.value)
/**
 * Multi-select updates, deletes or compares accounts: a viewer, who only compares,
 * has it on lists of accounts alone.
 */
const selectable = computed(
  () =>
    !shared.value && (can.capture || can.delete || listsProfiles(props.query)),
)
// An album shows posts' media; accounts have none to show.
const albums = computed(() => !listsProfiles(props.query))
const layout = computed(() =>
  albums.value && new URLSearchParams(props.query).get('layout') === 'album'
    ? 'album'
    : 'feed',
)
function changeLayout(value: 'feed' | 'album') {
  const q = new URLSearchParams(props.query)
  if (value === 'album') q.set('layout', value)
  else q.delete('layout')
  emit('search', q.toString())
}
// Selection is a mode of the list, in either layout: rows and tiles toggle
// instead of opening. The batch bar outlasts it, to link to the batch once
// started. The entry of history keeps the mode and what is selected, for
// each list of the page (posts, accounts, an account's own): leaving and
// coming back, or a reload, finds them as they were.
const entry = useEntryId()
const list = props.withinProfile
  ? 'within'
  : listsProfiles(props.query)
    ? 'profile'
    : 'post'
const selecting = useEntryState(`selecting:${list}`, false)
const selected = useEntryState<string[]>(`selected:${list}`, [])
const batch = shallowRef(selecting.value ? 1 : 0)
const listed = computed(() => props.items.map((a) => a.id))
/**
 * A selection come back to holds only what the list still has, once the
 * list is read: an item gone meanwhile is not acted on unseen.
 */
let restored = selecting.value
function keepListed(read: boolean) {
  if (!restored || props.loading || props.error) return
  // Nothing listed before the first read is no empty list yet.
  if (!props.items.length && !read) return
  restored = false
  const here = new Set(listed.value)
  const kept = selected.value.filter((id) => here.has(id))
  if (kept.length < selected.value.length) selected.value = kept
}
watch(
  () => [props.loading, props.items] as const,
  (_now, before) => keepListed(!!before?.[0]),
  { immediate: true },
)
// The view shown for another entry of its page takes that entry's mode
// (useEntryState), and the bar with it; no tick, nothing was started.
watch(entry, () => {
  batch.value = selecting.value ? batch.value || 1 : 0
  restored = selecting.value
  keepListed(false)
})
/** The selected accounts' keys, for comparing their relations. */
const selectedProfiles = computed(() => {
  const chosen = new Set(selected.value)
  return props.items.flatMap((a) => {
    const root = a.graph?.entities.find((e) => e.key === a.graph?.root)
    return chosen.has(a.id) && root && isProfileEntity(root)
      ? [accountKey(root)]
      : []
  })
})
// Starting multi-select ticks once; choosing items in it does not.
function startSelecting() {
  haptic('selection')
  selected.value = []
  selecting.value = true
  batch.value++
}
function closeBatch() {
  selecting.value = false
  batch.value = 0
  selected.value = []
}
// Esc leaves multi-select like Cancel does, unless something on top or a text field
// takes it: menus and sheets close themselves, the query box its list.
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !batch.value) return
  const target = event.target
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.matches(
        'textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"])',
      ))
  )
    return
  // Closed dropdowns and dialogs stay in the page, unrendered; a passive
  // layer (the toast region) is shown even when empty and never takes Esc.
  const layers = document.querySelectorAll(
    ':is(dialog, [popover], [role="menu"], [role="dialog"]):not([data-layer="passive"])',
  )
  if ([...layers].some((el) => el.getClientRects().length)) return
  closeBatch()
}
// On window, after what listens on the document (menus, popovers) had it;
// only while the bar shows on the page in view.
function listenEscape(on: boolean) {
  if (on) addEventListener('keydown', escape)
  else removeEventListener('keydown', escape)
}
watch(batch, (shown) => listenEscape(!!shown))
onActivated(() => listenEscape(!!batch.value))
onDeactivated(() => listenEscape(false))
onUnmounted(() => listenEscape(false))
// The multi-select bar takes the bottom bar's place while it shows, on this page.
const barKey = `selection:${useId()}`
watch(batch, (shown) => suppressTabBar(barKey, !!shown))
onActivated(() => suppressTabBar(barKey, !!batch.value))
onDeactivated(() => suppressTabBar(barKey, false))
onUnmounted(() => suppressTabBar(barKey, false))
/** The row whose ⋯ is open, and how it was opened. */
const rowMenu = shallowRef<Collection>()
const rowOpener = shallowRef<MenuOpener>()
function openRowMenu(collection: Collection, opener: MenuOpener) {
  rowMenu.value = collection
  rowOpener.value = opener
}
const deleting = shallowRef(false)
function deleted(withPosts: boolean) {
  const ids = selected.value
  deleting.value = false
  closeBatch()
  emit('deleted', ids, withPosts)
}
function toggle(id: string) {
  selected.value = selected.value.includes(id)
    ? selected.value.filter((item) => item !== id)
    : [...selected.value, id]
}
const mediaTypes = computed(
  () => new URLSearchParams(props.query).get('media_type') || '',
)
const sort = computed(() => listSort(props.query))
const highlight = computed(() => searchTerms(props.query))
// One account's list, or one filtered to a single platform, leaves out
// each row's platform: every row has the same.
const onePlatform = computed(
  () => !!props.withinProfile || !!listPlatform(props.query),
)
const groups = computed(() =>
  groupCollections(
    props.items,
    new Date(),
    searches(props.query) ? 'relevance' : sort.value,
  ),
)
const filtered = computed(() => {
  const q = new URLSearchParams(props.query)
  return [
    'tag',
    'not_tag',
    'rel_of',
    'post_type',
    'q',
    'author',
    'media_type',
    'visibility',
    'sensitive',
    'source_state',
    'from_date',
    'to_date',
  ].some((key) => !!q.get(key))
})
const empty = computed(
  () => !props.loading && !props.error && !props.items.length,
)
// Accounts are counted as accounts; anything else a list holds, as items.
// What the count left out follows it, as the filter summary is joined.
const totalText = computed(() => {
  if (props.total === undefined) return ''
  const count = `${props.total.toLocaleString('zh-CN')}${
    (
      props.listed === undefined
        ? listsProfiles(props.query)
        : countsProfiles(props.listed)
    )
      ? '个账号'
      : '条'
  }`
  const ignored = ignoredText(props.ignored)
  return ignored ? `${count} · ${ignored}` : count
})
/**
 * The toolbar: always on a list with filters, so refresh sits in one place
 * from the first paint and nothing comes or goes there as the list loads;
 * elsewhere only when it holds something.
 */
const toolbar = computed(
  () =>
    !props.hideFilters ||
    !!totalText.value ||
    (!selecting.value && !!props.items.length && selectable.value) ||
    albums.value ||
    !!slots.actions,
)
</script>

<template>
  <CollectionFilters
    v-if="!hideFilters"
    :query="query"
    :within-profile="withinProfile"
    :folder="folder"
    :reset="reset"
    :aside="asideFilters"
    :total="totalText"
    :conflict="contradictionText(contradiction)"
    @search="(value) => emit('search', value)"
    @tags-changed="(change) => emit('tagsChanged', change)"
  />
  <div
    v-if="toolbar"
    class="layout-bar mx-gutter mb-4 mt-3 flex flex-wrap gap-2 items-center justify-end"
  >
    <span
      v-if="totalText"
      class="total text-subtle mr-auto whitespace-nowrap tabular-nums text-13"
      >{{ totalText }}</span
    >
    <slot name="actions" />
    <button
      v-if="!selecting && items.length && selectable"
      type="button"
      class="text-link px-3 rounded-full bg-fill min-h-8.5 whitespace-nowrap text-14 active:opacity-70"
      @click="startSelecting"
    >
      多选
    </button>
    <LibraryLayoutToggle
      v-if="albums"
      :model-value="layout"
      @update:model-value="changeLayout"
    />
    <RefreshButton
      v-if="!hideFilters"
      :busy="refreshing"
      @refresh="emit('refresh')"
    />
  </div>
  <LoadError
    v-if="error && !items.length"
    :error="error"
    @retry="emit('retry')"
  />
  <CollectionAlbum
    v-if="layout === 'album'"
    :items="
      withinProfile
        ? items.filter(
            (item) =>
              !item.relation_types?.length ||
              item.relation_types.some(
                (type) => type === 'authored_by' || type === 'reposted',
              ),
          )
        : items
    "
    :media-types="mediaTypes"
    :show-sensitive="showSensitive"
    :loading="loading"
    :next="next"
    :error="error"
    :selected="selecting ? selected : undefined"
    @more="emit('more')"
    @toggle="toggle"
  />
  <template v-else>
    <ListSection
      v-for="group in groups"
      :key="group.label"
      class="feed"
      :title="group.label"
      plain
    >
      <CollectionRow
        v-for="a in group.items"
        :key="a.id"
        :collection="a"
        :enlarged-media="enlargedMedia"
        :sort="sort"
        :show-sensitive="showSensitive"
        :reposted-by="repostedBy"
        :highlight="highlight"
        :hide-platform="onePlatform"
        :selected="selecting ? selected.includes(a.id) : undefined"
        @toggle="toggle"
        @menu="openRowMenu"
      />
    </ListSection>
    <p
      v-if="empty && filtered"
      class="empty text-subtle leading-[1.7] m-0 px-8 py-12 text-center text-15"
    >
      {{ contradictionText(contradiction) || '没有匹配的收藏' }}
    </p>
    <ListSection v-if="loading" class="feed" plain
      ><CollectionSkeleton
    /></ListSection>
  </template>
  <InfiniteLoader
    v-if="next"
    :loading="loading"
    :error="error"
    @more="emit('more')"
  />
  <CollectionRowMenu
    v-if="rowMenu"
    :collection="rowMenu"
    :opener="rowOpener"
    @close="rowOpener = undefined"
    @deleted="(ids, withPosts) => emit('deleted', ids, withPosts)"
    @media-removed="emit('mediaRemoved')"
  />
  <BatchRefresh
    v-if="batch"
    :key="batch"
    :selected="selected"
    :listed="listed"
    :profiles="selectedProfiles"
    @select="(value) => (selected = value)"
    @started="selecting = false"
    @delete="deleting = true"
    @close="closeBatch"
    @media-removed="emit('mediaRemoved')"
  />
  <DeleteSheet
    v-if="batch && can.delete"
    :open="deleting"
    :ids="selected"
    :title="`删除${selected.length}项收藏？`"
    @deleted="deleted"
    @cancel="deleting = false"
  />
</template>

<style scoped>
/* Rows edge to edge without a card's corners, yet on the card's colour
   rather than the page's (a lighter grey in the dark; in light both are
   white), a hairline at each end. */
.feed :deep(.section-body) {
  margin-inline: 0;
  border-block: 1px solid var(--separator);
  background: var(--card);
}
.feed :deep(.section-title) {
  padding-inline: var(--gutter);
}
/* The toolbar's buttons come from the caller's slot, so they are styled
   from here. At a large text size they go on to a second line rather than
   wrap. */
.layout-bar :slotted(button) {
  min-height: 2.125rem;
  padding: 0 0.75rem;
  border-radius: 999px;
  font-size: 0.875rem;
  color: var(--link);
  background: var(--fill);
  white-space: nowrap;
}
.layout-bar :slotted(button:disabled) {
  color: var(--subtle);
}
.layout-bar :slotted(button:active:not(:disabled)) {
  opacity: 0.7;
}
</style>
