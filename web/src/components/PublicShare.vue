<script setup vapor lang="ts">
import { computed, nextTick, onUnmounted, shallowRef, watch } from 'vue'
import { useRoute, useRouter, type RouteLocationNormalized } from 'vue-router'
import { RouterView } from 'vue-router/experimental/vapor'
import { APIError, errorText, type PublicShareInfo } from '../api'
import { useRetry } from '../composables/useRetry'
import {
  entryId,
  onEntryLeave,
  pageId,
  readEntryState,
  writeEntryState,
} from '../entry-state'
import { headerRefresh } from '../header-actions'
import { backButton, host } from '../host'
import { hasSidebar } from '../layout'
import { readShare } from '../reads'
import { routeComponent, routeProps } from '../route-view'
import { restoreScroll } from '../scroll-restore'
import { detailTitle, kindOf, setDocumentTitle } from '../titles'
import ShareAside from './ShareAside.vue'
import AppLink from './ui/AppLink.vue'
import BackButton from './ui/BackButton.vue'
import EntryPage from './ui/EntryPage.vue'
import LoadError from './ui/LoadError.vue'
import RefreshButton from './ui/RefreshButton.vue'
// The frame of a public link: what the share opens, then pages of
// what it reaches, read without login. Sensitive media starts covered on
// every visit.
const route = useRoute()
const router = useRouter()
const slug = computed(() => String(route.params.slug ?? ''))
const share = shallowRef<PublicShareInfo>()
const error = shallowRef('')
const showSensitive = shallowRef(false)
let controller = new AbortController()
/** Read the share, when opened and again by retry or `useRetry`. */
async function open(value: string) {
  // Moved to the stored spelling below: the share read is this one.
  if (share.value && share.value.slug === value) return
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  share.value = undefined
  error.value = ''
  if (!value) return
  try {
    const found = await readShare(value, signal)
    if (signal.aborted) return
    share.value = found
    // Asked for in another spelling (case, NFC, an emoji's variation
    // selector): the address shows the one stored, as the owner wrote it.
    if (found.slug !== value)
      void router.replace({
        name: route.name,
        params: { ...route.params, slug: found.slug },
        query: route.query,
        hash: route.hash,
      })
  } catch (e) {
    if (signal.aborted) return
    error.value =
      e instanceof APIError && e.status === 404
        ? '链接不存在或已取消公开'
        : errorText(e)
  }
}
watch(slug, open, { immediate: true })
const retry = () => open(slug.value)
// Not read (offline, the server away): read again when it may work now.
useRetry(() => !!error.value, retry)
onUnmounted(() => controller.abort())
const nested = computed(() => route.name !== 'share')
watch(nested, (value) => backButton(value), { immediate: true })
const standalone = !host()?.initData
/**
 * From 700px the page is the column between thin lines, and from 1000px
 * the share's sidebar sits beside it (layout.ts); a visitor has no rail. A
 * graph takes the sidebar's room instead.
 */
const graph = computed(() => route.name === 'share-collection-graph')
const sidebarRoom = hasSidebar
const sidebar = computed(() => sidebarRoom.value && !graph.value)
const history = computed(() =>
  String(route.name ?? '').startsWith('share-collection-history'),
)
/** Data, the counts tab, has no media to cover. */
const counts = computed(() => route.name === 'share-collection-history-data')
const title = computed(() => {
  // An account's history; a post's is its counts alone (CollectionHistory).
  if (history.value)
    return kindOf(String(route.params.id)) === 'post' ? '统计趋势' : '历史'
  if (route.name === 'share-collection-graph') return '关系图谱'
  if (nested.value) return detailTitle(String(route.params.id))
  if (share.value?.target === 'collection')
    return detailTitle(share.value.collection_id ?? '')
  return share.value?.name ?? ''
})
watch(title, (value) => setDocumentTitle(value), { immediate: true })
const home = computed(() => ({ name: 'share', params: { slug: slug.value } }))
/** One cached view per page of history, as in the library. */
function viewKey(target: RouteLocationNormalized) {
  const { slug, id } = target.params
  return `${String(slug)}:${String(target.name)}:${String(id ?? '')}`
}
const pageKey = (target: RouteLocationNormalized) =>
  `${pageId.value}|${viewKey(target)}`
/**
 * How far a page was scrolled, at the address it then had (entry-state,
 * `view:<view>`): changed filters are another address, which starts at the
 * top.
 */
interface ViewState {
  at: string
  y: number
}
onUnmounted(
  onEntryLeave(() => {
    if (!route.meta.public) return
    writeEntryState(`view:${viewKey(route)}`, {
      at: route.fullPath,
      y: window.scrollY,
    } satisfies ViewState)
  }),
)
watch(
  () => [route.fullPath, entryId.value],
  async () => {
    const entry = entryId.value
    const kept = readEntryState<ViewState>(`view:${viewKey(route)}`)
    const y = kept?.at === route.fullPath ? kept.y : 0
    await nextTick()
    if (entryId.value === entry) restoreScroll(y)
  },
  { immediate: true },
)
const viewProps = computed(() =>
  route.name === 'share'
    ? { share: share.value, showSensitive: showSensitive.value }
    : { showSensitive: showSensitive.value },
)
</script>

<template>
  <!-- From 700px the page is the column between thin lines, centred with the
       sidebar by App's shell. Nothing in it widens the page sideways: a word
       or box too wide for it is cut at its edge (`overflow-x-clip`, unlike
       hidden, leaves the column no scroller, so its header still sticks to
       the window). -->
  <main
    class="page mx-auto pb-[max(2rem,var(--app-inset-bottom))] pt-[var(--app-inset-top)] max-w-240 overflow-x-clip min-h-dvh rail:(m-0 min-w-0 shadow-[-1px_0_0_var(--separator),1px_0_0_var(--separator)] [--page-header-height:3.3125rem])"
    :class="
      graph
        ? 'rail:(flex-[0_1_var(--column-roomy-width)] max-w-[var(--column-roomy-width)])'
        : 'rail:(flex-[0_1_var(--column-width)] max-w-[var(--column-width)])'
    "
  >
    <header
      class="bar px-heading pt-2.5 flex gap-1 min-h-12 items-center rail:(mb-2 py-1 frosted-[0.75rem] bg-page/85 min-h-[3.3125rem] top-[var(--app-inset-top)] sticky z-10)"
      :class="nested ? 'pb-3' : 'pb-0.5'"
      data-page-head
    >
      <!-- Telegram draws its own back button; only stand in for it
           elsewhere. -->
      <BackButton v-if="nested && standalone" />
      <h1
        class="font-semibold m-0 mr-auto min-w-0 truncate text-17 rail:(font-bold text-19)"
        data-row-title
      >
        {{ title }}
      </h1>
      <!-- Refresh for a page with no toolbar of its own (header-actions.ts),
           like the header's other icons; `!` over the button's own size and
           colour. -->
      <RefreshButton
        v-if="headerRefresh"
        class="!text-subtle !size-11"
        :busy="headerRefresh.busy"
        @refresh="headerRefresh.refresh()"
      />
      <button
        v-if="!counts"
        type="button"
        class="text-subtle rounded-full grid size-11 place-items-center aria-pressed:text-link active:bg-fill"
        aria-label="显示敏感内容"
        :aria-pressed="showSensitive"
        :title="showSensitive ? '隐藏敏感内容' : '显示敏感内容'"
        @click="showSensitive = !showSensitive"
      >
        <span
          class="size-5.5"
          :class="showSensitive ? 'i-lucide-eye' : 'i-lucide-eye-off'"
          aria-hidden="true"
        />
      </button>
    </header>
    <LoadError v-if="error" :error="error" @retry="retry" />
    <!-- The route's component, not the slot's `Component` (route-view.ts). -->
    <RouterView v-else v-slot="{ route: viewRoute }">
      <KeepAlive :max="7">
        <EntryPage
          :is="routeComponent(viewRoute)!"
          v-if="routeComponent(viewRoute)"
          :key="pageKey(viewRoute)"
          :entry="entryId"
          v-bind="{ ...routeProps(viewRoute), ...viewProps }"
        />
      </KeepAlive>
    </RouterView>
    <!-- The share's first page, which the sidebar links to where it shows:
         back steps there one page at a time. -->
    <p
      v-if="nested && !sidebar && !error"
      class="mx-0 mb-0 mt-2 text-center text-14"
    >
      <AppLink class="text-link px-4 py-3 inline-block" :to="home"
        >分享首页</AppLink
      >
    </p>
  </main>
  <ShareAside v-if="sidebar && !error" :share="share" />
</template>
