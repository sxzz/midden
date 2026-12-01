<script setup vapor lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  shallowRef,
  watch,
} from 'vue'
import { useRoute, useRouter, type RouteLocationNormalized } from 'vue-router'
import { RouterView } from 'vue-router/experimental/vapor'
import { menuOpener, type MenuOpener } from '../action-menu'
import {
  call,
  client,
  errorText,
  isSaved,
  type Collection,
  type LibraryFolder,
  type TagChange,
  type Watch,
} from '../api'
import { pageAside } from '../aside'
import { useCollection } from '../composables/useCollection'
import { useFolders } from '../composables/useFolders'
import { toast, toastFailure } from '../composables/useToast'
import { useWatch } from '../composables/useWatch'
import {
  entryId,
  onEntryLeave,
  pageId,
  readEntryState,
  writeEntryState,
} from '../entry-state'
import {
  apiQuery,
  folderAddress,
  folderFilter,
  folderKinds,
  folderModified,
  folderQuery,
  hasFilters,
  kindlessAddress,
  KINDS,
  listTab,
  onTab,
  savedFilter,
  tabKind,
  type Kind,
  type ListTab,
} from '../folders'
import { headerRefresh } from '../header-actions'
import { backButton, host, miniApp } from '../host'
import { RAIL, SIDEBAR, useMedia } from '../layout'
import {
  mediaRemovals,
  mediaRemoved,
  withRemovedMedia,
} from '../media-removals'
import { goBack } from '../navigation'
import { countsProfiles, present } from '../presentation'
import { listQuery } from '../reads'
import { isProfileEntity } from '../relations'
import { routeComponent, routeProps } from '../route-view'
import { restoreScroll } from '../scroll-restore'
import { showSensitive } from '../sensitive'
import { findEntry, findSection } from '../settings-sections'
import { activeTab, forgetPages, resetTab } from '../tab-state'
import { tabOf as barTabOf, isTabRoot } from '../tabbar'
import { detailTitle, kindOf, setDocumentTitle } from '../titles'
import { can } from '../user'
import AccountsDialog from './AccountsDialog.vue'
import ConfirmSheet from './ConfirmSheet.vue'
import FolderMenuSheet from './FolderMenuSheet.vue'
import FolderNameSheet from './FolderNameSheet.vue'
import FolderStatus from './FolderStatus.vue'
import FolderStrip from './FolderStrip.vue'
import ShareSheet from './ShareSheet.vue'
import SideAside from './SideAside.vue'
import SideRail from './SideRail.vue'
import TabBar from './TabBar.vue'
import AppLink from './ui/AppLink.vue'
import BackButton from './ui/BackButton.vue'
import EdgeBack from './ui/EdgeBack.vue'
import EntryPage from './ui/EntryPage.vue'
import PageTabs from './ui/PageTabs.vue'
import RefreshButton from './ui/RefreshButton.vue'
import UpdateSheet from './UpdateSheet.vue'
import WatchSheet from './WatchSheet.vue'
const route = useRoute()
const router = useRouter()
// Settings in the Mini App's menu opens the Settings tab at its start.
const settingsButton = miniApp('7.0')?.SettingsButton
const openSettings = () => {
  void resetTab(router, 'settings')
}
onMounted(() => {
  settingsButton?.onClick(openSettings)
  settingsButton?.show()
})
onUnmounted(() => {
  settingsButton?.offClick(openSettings)
  settingsButton?.hide()
})
// Posts and accounts are one set of filters on two lists: a tab carries the
// filters to the other (folders.ts onTab), and each list keeps its results
// and paging, so going back to a tab whose filters did not change costs
// nothing.
const tabs = [
  { value: 'x.post', label: '帖子' },
  { value: 'x.profile', label: '账号' },
] as const
type Tab = ListTab
const createList = (path: string) => ({
  collection: useCollection(),
  /** Where the list was last shown, filters included. */
  path,
  query: shallowRef(''),
  loadedQuery: undefined as string | undefined,
})
const lists: Record<Tab, ReturnType<typeof createList>> = {
  'x.post': createList('/'),
  'x.profile': createList('/?entity_type=x.profile,instagram.profile'),
}
/** The open folder's list; one at a time, so opening another reloads it. */
const folderList = createList('')
const kindLabels: Record<Kind, string> = { post: '帖子', profile: '账号' }
/**
 * A folder holds posts and accounts alike; each is its own list, and the
 * tabs only show when its results have both. Which one is shown is a view
 * choice (`tab` in the address), never part of the folder's filter.
 */
const folderKindsShown = shallowRef<Kind[]>([])
const folderKind = shallowRef<Kind>('post')
/** Counts by entity type for the last filter the open folder showed. */
let counted: { filter: string; types: Record<string, number> } | undefined
const all = [...Object.values(lists), folderList]
/** A route, shown or only resolved (a tab's last page). */
type ViewRoute = Pick<RouteLocationNormalized, 'fullPath' | 'params'> & {
  name?: RouteLocationNormalized['name'] | null
}
const queryOf = (target: ViewRoute) =>
  target.fullPath.split('?')[1]?.split('#')[0] || ''
function tabOf(target: ViewRoute): Tab {
  return listTab(queryOf(target))
}
const tab = computed(() => tabOf(route))
const id = computed(() =>
  route.name === 'collection' ? String(route.params.id) : '',
)
const folderId = computed(() =>
  route.name === 'folder' ? String(route.params.id) : '',
)
const captures = computed(() => route.name === 'captures')
/** Captures' own pages, which its tab bar switches between. */
const capturesTab = computed(
  () => captures.value || route.name === 'captures-watches',
)
/**
 * The capture accounts open as a dialog over whichever tab is shown, which
 * the address says (`?dialog=accounts`), so the tab stays as it was and a
 * link opens both.
 */
const accountsOpen = computed(
  () => capturesTab.value && route.query.dialog === 'accounts',
)
const accountsLink = computed(() => ({
  path: route.path,
  query: { ...route.query, dialog: 'accounts' },
}))
const captureTabs = computed(() => [
  { label: '采集记录', to: { name: 'captures' }, on: captures.value },
  {
    label: '定期更新',
    to: { name: 'captures-watches' },
    on: route.name === 'captures-watches',
  },
])
/** Back to the tab under it: through history when it was opened there. */
function closeAccounts() {
  const { dialog: _, ...query } = route.query
  const under = router.resolve({ path: route.path, query }).fullPath
  if (router.options.history.state.back === under) router.back()
  else void router.replace(under)
}
const capture = computed(() => route.name === 'capture')
/** An account's history, on one of its tabs; data alone has no media. */
const historyPage = computed(() =>
  String(route.name ?? '').startsWith('collection-history'),
)
const graphPage = computed(() => route.name === 'collection-graph')
const comparePage = computed(() => route.name === 'compare')
const relationsPage = computed(() => route.name === 'relations')
const settingsPage = computed(() => barTabOf(route.name) === 'settings')
/** The library's own lists: Explore's root. */
const home = computed(() => route.name === 'collections')
/**
 * Any page but the open tab's own root, which Back returns from: a page
 * opened from it, another tab's root shown in this one included.
 */
const nested = computed(
  () => !isTabRoot(route.name) || barTabOf(route.name) !== activeTab.value,
)
const {
  folders,
  loaded: foldersLoaded,
  error: foldersError,
  load: loadFolders,
  create: createFolder,
  update: updateFolder,
  remove: removeFolder,
  retag: retagFolders,
} = useFolders()
const folder = computed(() =>
  folders.value.find((f) => f.id === folderId.value),
)
/** The open folder as the admin has it, which they may change. */
const savedFolder = computed(() =>
  folder.value && isSaved(folder.value) ? folder.value : undefined,
)
/** Whether the folder's ⋯ has anything for this user. */
const folderMenuShown = computed(
  () =>
    !!savedFolder.value &&
    (can.capture || can.share || can.organize || can.delete),
)
/** The open folder's scheduled update, named in its menu. */
const { trailing: watchTrailing, changed: watchSaved } = useWatch(() =>
  folderId.value && can.capture
    ? { target: 'folder', id: folderId.value }
    : undefined,
)
function watchChanged(w: Watch | undefined) {
  watchSaved(w)
  sheet.value = ''
}
const titles: Record<string, string> = {
  collections: '收藏库',
  captures: '采集',
  'captures-watches': '采集',
  capture: '采集记录',
  'collection-graph': '关系图谱',
  compare: '关系对比',
  relations: '关系',
  settings: '设置',
}
const title = computed(() => {
  if (folderId.value) return folder.value?.name || '收藏夹'
  if (id.value) {
    const listed = all
      .flatMap(({ collection }) => collection.items.value)
      .find((item) => item.id === id.value)
    return detailTitle(id.value, listed)
  }
  // A section or an entry of Settings is titled by its own name.
  if (route.name === 'settings-entry')
    return findEntry(String(route.params.section), String(route.params.entry))!
      .label
  if (route.name === 'settings-section')
    return findSection(String(route.params.section))!.label
  // A post's history is its counts alone (CollectionHistory).
  if (historyPage.value)
    return kindOf(String(route.params.id)) === 'post' ? '统计趋势' : '历史'
  return titles[String(route.name)] || '收藏库'
})
watch(title, (value) => setDocumentTitle(value), { immediate: true })
/**
 * Library and Captures say what they are by their tabs: no header, its actions at
 * the tabs' right, the title only for screen readers and the window. Shown
 * in another tab they are pages opened from it, with the header for Back.
 */
const untitled = computed(
  () => (home.value || capturesTab.value) && !nested.value,
)
/**
 * The desktop layout (layout.ts): the rail in the bottom bar's place, and
 * from 1000px the sidebar. Relation graphs need the room more than a
 * sidebar would fill it: there the column takes the sidebar's width too.
 */
const wide = useMedia(RAIL)
const sidebarRoom = useMedia(SIDEBAR)
const roomy = computed(
  () =>
    graphPage.value ||
    comparePage.value ||
    relationsPage.value ||
    settingsSplit.value,
)
const sidebar = computed(() => sidebarRoom.value && !roomy.value)
/**
 * Settings from 1000px is two columns of its own, the list and what is chosen,
 * each with its heading (SettingsView): the sidebar's room is the second
 * column's, and the page's header is theirs.
 */
const settingsSplit = computed(() => settingsPage.value && sidebarRoom.value)
/** The shown list's count, for the header's second line or the sidebar. */
const shownTotal = computed(() => {
  if (!home.value && !folderId.value) return ''
  const list = folderId.value ? folderList : lists[tab.value]
  const total = list.collection.total.value
  return total === undefined
    ? ''
    : `${total.toLocaleString('zh-CN')}${countsProfiles(list.loadedQuery ?? '') ? '个账号' : '条'}`
})
/**
 * Under the title on a desktop, as X's header gives a count or a handle.
 * The count only while there is no sidebar, whose Results section says it.
 */
const subtitle = computed(() => {
  if (shownTotal.value) return sidebar.value ? '' : shownTotal.value
  const detail = pageAside.value
  const graph = detail?.collection?.graph
  const root = graph?.entities.find((entity) => entity.key === graph.root)
  if (!id.value || detail?.id !== id.value || !isProfileEntity(root)) return ''
  const handle = present(detail.collection!).handle
  return handle ? `@${handle}` : ''
})
// Telegram draws its own back button; only stand in for it elsewhere.
const standalone = !host()?.initData
/** Telegram on an iPhone has no back gesture of its own (EdgeBack). */
const edgeBack = !standalone && host()?.platform === 'ios'
const savedAt = computed(() => {
  for (const { collection } of all) {
    const found = collection.items.value.find((a) => a.id === id.value)
    if (found) return found.saved_at
  }
  return undefined
})
let listRoute = '/'
/** The library's filters as last shown, which both of its tabs show. */
let homeQuery = ''
// The last few pages of history stay alive, each with a view of its own
// (EntryPage), so going back or switching tabs neither refetches nor
// rebuilds them. Only a speed-up: a page let go, or reloaded, is put back
// from its state (entry-state). Bounded so a long chain of profile hops
// cannot keep every visited detail in memory.
const cachedViews = 10
const removed = shallowRef<string[]>([])
/** Cache identity of a view: one entry per list tab, one per collection. */
function viewKey(target: ViewRoute) {
  if (target.name === 'collections') return `collections:${tabOf(target)}`
  if (target.name === 'folder') return 'folder'
  // Pages without parameters are one view each; Settings' sections are one.
  if (
    target.name === 'captures' ||
    target.name === 'captures-watches' ||
    target.name === 'relations'
  )
    return target.name
  // Settings' list, sections and entries are one view, which shows them.
  if (barTabOf(target.name ?? undefined) === 'settings') return 'settings'
  if (target.name === 'capture') return `capture:${String(target.params.id)}`
  // Each tab of history is a view of its own, like Captures' tabs.
  if (String(target.name ?? '').startsWith('collection-history'))
    return `${String(target.name)}:${String(target.params.id)}`
  if (target.name === 'collection-graph')
    return `graph:${String(target.params.id)}`
  if (target.name === 'compare') return 'compare'
  const key = String(target.params.id)
  // Returning to a collection we deleted must reload, not show the cached copy.
  return removed.value.includes(key) ? `${key}#removed` : key
}
/**
 * Settings is one view for all its pages, as it was before pages had views
 * of their own: from 1000px its list stays beside what is chosen, with its
 * search box, from one page to the next.
 */
const sharedView = (target: ViewRoute) =>
  barTabOf(target.name ?? undefined) === 'settings'
/** The view a page of history shows: one cached view each. */
const pageKey = (target: ViewRoute) =>
  sharedView(target) ? viewKey(target) : `${pageId.value}|${viewKey(target)}`
/**
 * What an entry of history keeps of a view (entry-state, `view:<view>`):
 * how far it was scrolled and how many items its list had loaded, at the
 * address it then had. Changed filters are another address: the list starts
 * over.
 */
interface ViewState {
  at: string
  y: number
  loaded?: number
}
/** The list the page shows, when it is the library's or a folder's. */
const shownList = () =>
  home.value ? lists[tab.value] : folderId.value ? folderList : undefined
onUnmounted(
  onEntryLeave(() => {
    if (!route.name) return
    writeEntryState(`view:${viewKey(route)}`, {
      at: route.fullPath,
      y: window.scrollY,
      loaded: shownList()?.collection.items.value.length,
    } satisfies ViewState)
  }),
)
/**
 * Show the list for the address, loading it unless already shown; with as
 * many items as the page had (`loaded`) when it is come back to.
 */
async function show(
  list: ReturnType<typeof createList>,
  loaded = 0,
  query = queryOf(route),
  effectiveQuery = apiQuery(query, tabKind(tab.value)),
) {
  listRoute = list.path = route.fullPath
  list.query.value = query
  // A list whose last read failed reads again whenever it is shown: the
  // page cache never keeps a failure.
  const failed = !!list.collection.error.value && !list.collection.loading.value
  if (list.loadedQuery !== effectiveQuery || failed) {
    list.loadedQuery = effectiveQuery
    await list.collection.load(effectiveQuery, false, loaded)
  } else await list.collection.fill(loaded)
}
/**
 * The API query of a folder's list: a viewer's starts from the folder on
 * the server (`folder=<id>`), the address holding only their own filters;
 * the admin's address holds the folder's filter as they may have changed
 * it, and names the folder (`from_folder`) so that on the accounts tab
 * what it saved applies as saved, only what was added left out.
 */
function inFolder(query: string, saved: LibraryFolder) {
  const q = new URLSearchParams(query)
  q.set(isSaved(saved) ? 'from_folder' : 'folder', saved.id)
  return q.toString()
}
/** The kinds a folder filter's results hold. */
async function kindsFor(filter: string, saved: LibraryFolder): Promise<Kind[]> {
  // The folders were just loaded with their own counts, which are what its
  // tabs show while nothing was added to what it saved.
  // Not counted yet: both tabs, as with an unknown count.
  if (filter === (isSaved(saved) ? savedFilter(saved) : folderFilter('')))
    return folderKinds(saved.types ?? undefined)
  if (counted?.filter !== filter) {
    const q = new URLSearchParams(inFolder(filter, saved))
    try {
      const { types } = await call(
        client.collections.count.$get({
          query: listQuery(q),
        }),
      )
      counted = { filter, types }
    } catch {
      // Unknown, so both tabs stay available.
      return KINDS
    }
  }
  return folderKinds(counted.types)
}
/** Show the open folder's list for the address, on the tab it asks for. */
async function showFolder(saved: LibraryFolder, key: string, loaded = 0) {
  const address = queryOf(route)
  const kinds = await kindsFor(folderFilter(address), saved)
  if (viewKey(route) !== key || queryOf(route) !== address) return false
  const asked = new URLSearchParams(address).get('tab')
  const kind = kinds.find((k) => k === asked) ?? kinds[0] ?? 'post'
  folderKindsShown.value = kinds
  folderKind.value = kind
  // The view and the filters read the kind from the query they are given.
  const shown = new URLSearchParams(address)
  shown.set('tab', kind)
  await show(
    folderList,
    loaded,
    shown.toString(),
    inFolder(apiQuery(address, kind), saved),
  )
  return true
}
function folderTabLink(kind: Kind) {
  const q = new URLSearchParams(queryOf(route))
  q.set('tab', kind)
  return `/folder/${folderId.value}?${q}`
}
/** The library's address on a tab with the filters of `query`, its own. */
function homeLink(kind: Kind, query = homeQuery) {
  const q = onTab(query, kind)
  return `/${q ? `?${q}` : ''}`
}
/** Posts and Accounts as X's tabs, the other one with the filters shown. */
const homeTabs = computed(() =>
  tabs.map((option) => ({
    label: option.label,
    to:
      tab.value === option.value
        ? route.fullPath
        : homeLink(tabKind(option.value), queryOf(route)),
    on: tab.value === option.value,
  })),
)
const folderTabs = computed(() =>
  folderKindsShown.value.map((kind) => ({
    label: kindLabels[kind],
    to: folderTabLink(kind),
    on: folderKind.value === kind,
  })),
)
let shownPage = ''
watch(
  // The entry as well: a tab may bring back a page of the same address.
  () => [route.fullPath, entryId.value],
  async () => {
    backButton(nested.value)
    // Posts or accounts typed in the query (`type:profile`), as a link or
    // the sidebar's search may bring it: the tab says it instead.
    const kindless =
      home.value || folderId.value
        ? kindlessAddress(queryOf(route), !!folderId.value)
        : undefined
    if (kindless !== undefined) {
      void router.replace(
        folderId.value
          ? `/folder/${folderId.value}?${folderAddress(kindless)}`
          : `/${kindless ? `?${kindless}` : ''}`,
      )
      return
    }
    const key = viewKey(route)
    const page = pageKey(route)
    const entry = entryId.value
    const current = () => pageKey(route) === page && entryId.value === entry
    // Counts change with what was saved meanwhile; a list shown again
    // refreshes them, filtering within it does not.
    const arrived = page !== shownPage
    shownPage = page
    // As the page left this view, unless its address changed since: a page
    // not shown before starts at the top, even when a view of it is cached.
    const kept = readEntryState<ViewState>(`view:${key}`)
    const left = kept?.at === route.fullPath ? kept : undefined
    if (home.value) {
      homeQuery = queryOf(route)
      if (arrived) void loadFolders()
      await show(lists[tab.value], left?.loaded)
    } else if (folderId.value) {
      if (arrived) {
        counted = undefined
        folderKindsShown.value = []
      }
      if (arrived || !foldersLoaded.value) await loadFolders()
      const saved = folder.value
      if (!saved || !current()) return
      // A bare folder address (a bookmark) shows the folder's filter; a
      // viewer's has none to show.
      const query = new URLSearchParams(queryOf(route))
      const layout = query.get('layout')
      const shownTab = query.get('tab')
      query.delete('layout')
      query.delete('tab')
      if (!query.size && isSaved(saved)) {
        const target = new URLSearchParams(folderQuery(savedFilter(saved)))
        if (layout) target.set('layout', layout)
        if (shownTab) target.set('tab', shownTab)
        void router.replace(`/folder/${saved.id}?${target}`)
        return
      }
      if (!(await showFolder(saved, key, left?.loaded))) return
    }
    // Wait for the cached view to be reinserted so its height is back.
    await nextTick()
    if (current()) restoreScroll(left?.y ?? 0)
  },
  { immediate: true },
)
function updated(collection: Collection) {
  // Match the collection that finished, not whichever detail is on screen: a
  // capture can report back after the user moved on to another collection.
  for (const { collection: list } of all)
    list.items.value = list.items.value.map((a) =>
      a.id === collection.id ? { ...collection, saved_at: a.saved_at } : a,
    )
}
/**
 * Collections are gone. Their accounts' posts may have gone with them, and
 * which ones only the server knows: then every list reloads.
 */
function forget(ids: string[], withPosts: boolean) {
  for (const { collection } of all) for (const id of ids) collection.remove(id)
  counted = undefined
  removed.value = [...removed.value, ...ids]
  forgetPages((path) => ids.some((id) => path.startsWith(`/collection/${id}`)))
  if (withPosts) stale()
}
function deleted(id: string, withPosts: boolean) {
  forget([id], withPosts)
  void router.push(listRoute)
}
/**
 * The list's filters changed: the same page said another way, in place of
 * the address, so Back leaves the list rather than step through them.
 */
function search(q: string) {
  let target = `/${q ? `?${q}` : ''}`
  if (folderId.value) target = `/folder/${folderId.value}?${folderAddress(q)}`
  if (route.fullPath === target) {
    const list = folderId.value ? folderList : lists[tab.value]
    if (list.loadedQuery !== undefined)
      void list.collection.load(list.loadedQuery)
  } else void router.replace(target)
}
/** What the lists hold changed; reload them when they are next shown. */
function stale() {
  for (const list of all) list.loadedQuery = undefined
  counted = undefined
}
// Media removed from the viewer, which opens from every list: the list shown
// loads again, the others when next shown.
watch(mediaRemovals, () => {
  const shown = folderId.value ? folderList : lists[tab.value]
  const query = shown.loadedQuery
  stale()
  if (query !== undefined) {
    shown.loadedQuery = query
    void shown.collection.load(query)
  }
})
// One media item removed from the viewer: it shows as removed where the lists
// hold it, its post's size less. The lists are not loaded again, so
// the page does not flash or move under the viewer.
watch(mediaRemoved, (change) => {
  if (!change) return
  for (const { collection } of all)
    collection.items.value = collection.items.value.map((item) =>
      item.id === change.collection
        ? withRemovedMedia(item, change.asset, change.effect)
        : item,
    )
})
// Captures change what the lists hold.
function saved() {
  stale()
}
/** Lists filtered on an edited tag hold other items now. */
function tagsChanged(change: TagChange) {
  if (change.to?.id !== change.from) retagFolders(change.from, change.to?.id)
  stale()
  void loadFolders()
}
/** What the current list shows, as an address query. */
const shownQuery = computed(() =>
  folderId.value ? folderList.query.value : lists[tab.value].query.value,
)
const modified = computed(
  () =>
    !!savedFolder.value &&
    can.organize &&
    !!folderList.query.value &&
    folderModified(folderList.query.value, savedFilter(savedFolder.value)),
)
const canSave = computed(
  () => home.value && can.organize && hasFilters(shownQuery.value),
)
type Sheet =
  '' | 'create' | 'menu' | 'rename' | 'delete' | 'share' | 'update' | 'watch'
const sheet = shallowRef<Sheet>('')
const busy = shallowRef(false)
const sheetError = shallowRef('')
function openSheet(value: Sheet) {
  sheetError.value = ''
  sheet.value = value
}
/** How the folder's menu was last opened (see action-menu.ts). */
const folderMenu = shallowRef<MenuOpener>()
function openFolderMenu(event: MouseEvent) {
  folderMenu.value = menuOpener(event)
  openSheet('menu')
}
/** Records of the folder updates started here, by folder. */
const folderRecords = shallowRef<Record<string, string>>({})
function folderUpdated(recordId: string) {
  const current = savedFolder.value
  sheet.value = ''
  if (current)
    folderRecords.value = { ...folderRecords.value, [current.id]: recordId }
}
/**
 * Save what the list shows as a new folder, and continue inside it on the
 * kind shown.
 */
async function saveFolder(name: string) {
  busy.value = true
  sheetError.value = ''
  const query = shownQuery.value
  const kind = folderId.value ? folderKind.value : tabKind(tab.value)
  try {
    const created = await createFolder(name, folderFilter(query))
    sheet.value = ''
    toast('已存为收藏夹')
    const address = new URLSearchParams(folderQuery(savedFilter(created)))
    const layout = new URLSearchParams(query).get('layout')
    if (layout) address.set('layout', layout)
    address.set('tab', kind)
    const target = `/folder/${created.id}?${address}`
    if (folderId.value) void router.replace(target)
    else void router.push(target)
  } catch (e) {
    sheetError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function updateFilter() {
  const current = savedFolder.value
  if (!current || busy.value) return
  busy.value = true
  try {
    await updateFolder(current.id, {
      filter: folderFilter(folderList.query.value),
    })
    toast('已保存条件')
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
async function rename(name: string) {
  const current = savedFolder.value
  if (!current) return
  busy.value = true
  sheetError.value = ''
  try {
    await updateFolder(current.id, { name })
    sheet.value = ''
  } catch (e) {
    sheetError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function deleteFolder() {
  const current = savedFolder.value
  if (!current) return
  busy.value = true
  try {
    await removeFolder(current.id)
    sheet.value = ''
    toast('已删除收藏夹')
    void router.push(homeLink(folderKind.value))
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
function listProps(list: ReturnType<typeof createList>, error = '') {
  const { collection, query } = list
  return {
    items: collection.items.value,
    showSensitive: showSensitive.value,
    query: query.value,
    listed: list.loadedQuery,
    loading: collection.loading.value,
    refreshing: collection.refreshing.value,
    error: error || collection.error.value,
    next: collection.next.value,
    total: collection.total.value,
    ignored: collection.ignored.value,
    contradiction: collection.contradiction.value,
    asideFilters: true,
    onSearch: search,
    onRefresh: () => {
      if (list.loadedQuery !== undefined) void collection.refresh()
    },
    onTagsChanged: tagsChanged,
    onMore: collection.more,
    onRetry: () => {
      if (list.loadedQuery !== undefined) void collection.load(list.loadedQuery)
    },
    onDeleted: (ids: string[], withPosts: boolean) => {
      const shown = list.loadedQuery
      forget(ids, withPosts)
      if (withPosts && shown !== undefined) {
        list.loadedQuery = shown
        void collection.load(shown)
      }
    },
    // Sizes changed, and sorting by them may reorder the list.
    onMediaRemoved: () => {
      if (list.loadedQuery !== undefined) void collection.load(list.loadedQuery)
    },
  }
}
const viewProps = computed(() => {
  if (settingsPage.value)
    return {
      onCleared: () => {
        for (const { collection } of all) collection.items.value = []
        saved()
      },
    }
  if (captures.value || capture.value) return { onSaved: saved }
  if (route.name === 'captures-watches') return {}
  if (
    historyPage.value ||
    graphPage.value ||
    comparePage.value ||
    relationsPage.value
  )
    return { showSensitive: showSensitive.value }
  if (id.value)
    return {
      savedAt: savedAt.value,
      showSensitive: showSensitive.value,
      onDeleted: deleted,
      onRemoved: forget,
      onAnnotationsSaved: stale,
      onUpdated: updated,
    }
  if (folderId.value) {
    const missing = foldersLoaded.value && !folder.value
    const props = listProps(
      folderList,
      missing ? foldersError.value || '收藏夹不存在或已删除' : '',
    )
    // Not this folder's items: another folder's, or none to show. Until its
    // tabs are known, it is loading.
    if (missing || folderList.path !== route.fullPath)
      Object.assign(props, {
        items: [],
        next: '',
        total: undefined,
        ignored: [],
        contradiction: undefined,
        loading: !missing,
      })
    // Reset returns to what the folder saved; a viewer's address holds only
    // their own filters, the server starting from the folder.
    Object.assign(props, {
      folder: true,
      reset: savedFolder.value
        ? folderQuery(savedFilter(savedFolder.value))
        : undefined,
    })
    if (missing) props.onRetry = loadFolders
    return props
  }
  return listProps(lists[tab.value])
})
</script>

<template>
  <SideRail v-if="wide" />
  <main class="page" :class="{ roomy, untitled, split: settingsSplit }">
    <EdgeBack
      v-if="edgeBack && nested && !wide"
      :key="`${entryId}|${route.fullPath}`"
      @back="goBack(router)"
    />
    <h1 v-if="untitled" class="visually-hidden">{{ title }}</h1>
    <header
      v-else-if="!settingsSplit"
      class="bar"
      :class="{ spaced: !home }"
      data-page-head
    >
      <BackButton v-if="nested && standalone" />
      <div v-if="wide" class="heading">
        <h1>{{ title }}</h1>
        <p v-if="subtitle" class="subtitle">{{ subtitle }}</p>
      </div>
      <h1 v-else data-row-title>{{ title }}</h1>
      <RefreshButton
        v-if="headerRefresh"
        class="header-refresh"
        :busy="headerRefresh.busy"
        @refresh="headerRefresh.refresh()"
      />
      <button
        v-if="folderMenuShown"
        type="button"
        class="icon-button"
        aria-label="管理收藏夹"
        title="管理收藏夹"
        aria-haspopup="menu"
        :aria-expanded="sheet === 'menu'"
        @click="openFolderMenu"
      >
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5.5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="18.5" cy="12" r="1.6" />
        </svg>
      </button>
    </header>
    <PageTabs v-if="capturesTab" label="采集" :tabs="captureTabs">
      <template #end>
        <AppLink
          class="tabs-end"
          :to="accountsLink"
          aria-label="采集账号"
          title="采集账号"
        >
          <svg
            viewBox="0 0 24 24"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="9" cy="8" r="3.5" />
            <path d="M2.5 20c.6-3.6 3.2-6 6.5-6 1.4 0 2.6.4 3.6 1.1" />
            <circle cx="17.5" cy="15.5" r="2.5" />
            <path d="m19.3 17.3 2.7 2.7M21 19l-1 1" />
          </svg>
        </AppLink>
      </template>
    </PageTabs>
    <PageTabs v-if="home" label="类型" :tabs="homeTabs" replace />
    <FolderStrip v-if="home" :folders="folders" />
    <PageTabs
      v-if="folderId && folderKindsShown.length > 1"
      label="类型"
      :tabs="folderTabs"
      replace
    />
    <!-- Beside the sidebar it heads the sidebar instead (below). -->
    <FolderStatus
      v-if="modified && !sidebar"
      :busy="busy"
      @save-as="openSheet('create')"
      @save="updateFilter"
    />
    <!-- The route's component, not the slot's `Component` (route-view.ts). -->
    <RouterView v-slot="{ route: viewRoute }">
      <KeepAlive :max="cachedViews">
        <EntryPage
          :is="routeComponent(viewRoute)!"
          v-if="routeComponent(viewRoute)"
          :key="pageKey(viewRoute)"
          :entry="sharedView(viewRoute) ? undefined : entryId"
          v-bind="{ ...routeProps(viewRoute), ...viewProps }"
        >
          <template v-if="canSave" #actions>
            <button type="button" @click="openSheet('create')">
              存为收藏夹
            </button>
          </template>
        </EntryPage>
      </KeepAlive>
    </RouterView>
    <FolderNameSheet
      :open="sheet === 'create'"
      :title="folder ? '另存为收藏夹' : '存为收藏夹'"
      confirm-label="保存"
      :busy="busy"
      :error="sheetError"
      @submit="saveFolder"
      @cancel="sheet = ''"
    />
    <FolderNameSheet
      v-if="savedFolder"
      :open="sheet === 'rename'"
      title="重命名收藏夹"
      confirm-label="保存"
      :name="savedFolder.name"
      :busy="busy"
      :error="sheetError"
      @submit="rename"
      @cancel="sheet = ''"
    />
    <FolderMenuSheet
      v-if="savedFolder"
      :open="sheet === 'menu'"
      :opener="folderMenu"
      :name="savedFolder.name"
      :progress="folderRecords[savedFolder.id]"
      :watching="watchTrailing"
      @update="openSheet('update')"
      @watch="openSheet('watch')"
      @navigate="sheet = ''"
      @share="openSheet('share')"
      @rename="openSheet('rename')"
      @delete="openSheet('delete')"
      @cancel="sheet = ''"
    />
    <UpdateSheet
      v-if="savedFolder"
      :open="sheet === 'update'"
      :target="{ target: 'folder', id: savedFolder.id }"
      @started="folderUpdated"
      @cancel="sheet = ''"
    />
    <WatchSheet
      v-if="savedFolder"
      :open="sheet === 'watch'"
      :target="{ target: 'folder', id: savedFolder.id }"
      :label="`收藏夹「${savedFolder.name}」`"
      @changed="watchChanged"
      @navigate="sheet = ''"
      @cancel="sheet = ''"
    />
    <ShareSheet
      v-if="savedFolder"
      :id="savedFolder.id"
      :open="sheet === 'share'"
      target="folder"
      :title="`公开分享收藏夹「${savedFolder.name}」`"
      @cancel="sheet = ''"
    />
    <ConfirmSheet
      v-if="savedFolder"
      :open="sheet === 'delete'"
      :title="`删除收藏夹「${savedFolder.name}」`"
      description="收藏夹中的收藏不会被删除。"
      confirm-label="删除收藏夹"
      :busy="busy"
      @confirm="deleteFolder"
      @cancel="sheet = ''"
    />
    <AccountsDialog
      v-if="capturesTab"
      :open="accountsOpen"
      @close="closeAccounts"
    />
    <TabBar v-if="!wide" />
  </main>
  <SideAside v-if="sidebar" :folders="folders" :total="shownTotal">
    <template v-if="modified" #top>
      <FolderStatus
        aside
        :busy="busy"
        @save-as="openSheet('create')"
        @save="updateFilter"
      />
    </template>
  </SideAside>
</template>

<style scoped>
.page {
  max-width: 960px;
  margin: 0 auto;
  min-height: 100dvh;
  /* Nothing in the column widens the page sideways: a word or box too
     wide for it is cut at its edge. Unlike hidden, this leaves the column
     no scroller, so its header still sticks to the window. */
  overflow-x: clip;
  padding-top: var(--app-inset-top);
  /* The bottom bar's room, and some more so the end does not touch it. */
  padding-bottom: calc(var(--tab-bar-space, 16px) + 16px);
}
.bar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 48px;
  padding: 10px calc(var(--gutter) + 4px) 2px;
}
.icon-button {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  color: var(--subtle);
}
/* Pages other than the lists start with a section, which needs room from
   the bar. */
.bar.spaced {
  padding-bottom: 12px;
}
/* Refresh for a page with no toolbar of its own (header-actions.ts), like the
   header's other icons. */
.bar > .header-refresh {
  width: 44px;
  height: 44px;
  color: var(--subtle);
}
/* Header actions sit at the trailing edge whichever of them are shown. */
.bar > h1,
.heading {
  margin-right: auto;
}
.heading {
  min-width: 0;
}
.subtitle {
  margin: 0;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.3;
  color: var(--subtle);
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
/* No header (Library, Captures): the tabs stick at the top. */
.page.untitled {
  --page-header-height: 0px;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
/* Capture Accounts, at the right of Captures' tabs, where X has its +. */
.tabs-end {
  display: grid;
  flex: none;
  place-items: center;
  width: 53px;
  color: var(--text);
}
/* In the chip of Telegram's control row (PageTabs), one of its segments. */
@media (max-width: 699px) {
  :global(html.host-control-row .tabs-end) {
    width: 30px;
    border-radius: 999px;
  }
}
.tabs-end:active {
  background: color-mix(in srgb, var(--text) 6%, transparent);
}
@media (hover: hover) {
  .tabs-end:hover {
    background: color-mix(in srgb, var(--text) 6%, transparent);
  }
}
/* At the column's edge, which clips: ringed inside, square as the tabs. */
.tabs-end:focus-visible {
  outline-offset: -2px;
  border-radius: 0;
}
.icon-button:active {
  background: var(--fill);
}
.icon-button:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}
h1 {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
/* A changed folder says so above its filters, with what can be done. */
/* The desktop layout (layout.ts), X's: the rail, the column between
   thin lines, the sidebar, centred together (App's .shell). The column's
   header stays at the top as the page scrolls. */
@media (min-width: 700px) {
  .page {
    /* Where what sticks under the header (PageTabs) stops. */
    --page-header-height: 53px;
    flex: 0 1 var(--column-width);
    min-width: 0;
    max-width: var(--column-width);
    margin: 0;
    box-shadow:
      -1px 0 0 var(--separator),
      1px 0 0 var(--separator);
  }
  /* A graph takes the sidebar's room as well. */
  .page.roomy {
    flex-basis: var(--column-roomy-width);
    max-width: var(--column-roomy-width);
  }
  /* Settings' two columns fill the window and keep their own room at the
     end (SettingsView): more here would only scroll a page that fits. */
  .page.split {
    padding-bottom: 0;
  }
  .bar {
    position: sticky;
    top: var(--app-inset-top);
    z-index: 10;
    min-height: 53px;
    margin-bottom: 8px;
    padding: 4px calc(var(--gutter) + 4px);
    background: color-mix(in srgb, var(--page) 85%, transparent);
    -webkit-backdrop-filter: saturate(180%) blur(12px);
    backdrop-filter: saturate(180%) blur(12px);
  }
  .bar.spaced {
    padding-bottom: 4px;
  }
  @media (hover: hover) {
    .icon-button:hover {
      background: var(--fill);
    }
  }
  .bar h1 {
    font-size: 19px;
    font-weight: 700;
  }
}
</style>
