<script setup vapor lang="ts">
import {
  computed,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  provide,
  reactive,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import {
  call,
  client,
  errorText,
  type Author,
  type Tag,
  type TagChange,
} from '../api'
import { filterSlot, placeFilterCard } from '../aside'
import { useFold } from '../composables/useFold'
import { useEntryState } from '../entry-state'
import { FILTER_CARD, type Condition } from '../filter-card'
import { FILTER_MODES, filterMode, type FilterMode } from '../filter-mode'
import { folderFilter, localDay, onTab, PROFILE_TYPES } from '../folders'
import { hasSidebar } from '../layout'
import { isLink, linkedCollection, NOT_SAVED } from '../link-search'
import {
  entityType,
  isPlatformId,
  kindOf,
  KINDS,
  PLATFORM_IDS,
  platformIdOf,
  platformName,
  PLATFORMS,
  type Kind,
} from '../platforms'
import { listSort, listsProfiles, searches } from '../presentation'
import {
  composeQuery,
  exclusionTerms,
  hasTerms,
  joinQuery,
  plainWords,
  POST_TYPES,
  printQuery,
  readQuery,
  searchesWords,
  selection,
  splitQuery,
  takeExclusions,
  takeKind,
  withoutSort,
  wordsQuery,
  type Controls,
} from '../query'
import { readAuthors } from '../reads'
import { defaultRelMin, isRel, relMinOf, type Rel } from '../relation-filter'
import { shareSlug } from '../share'
import {
  orderNames as namesOf,
  SORT_NAMES,
  sortTerm,
  sortValues,
  submittedSort,
  withOrder,
  type SortTerm,
} from '../sort-term'
import { can } from '../user'
import ConditionChips from './ConditionChips.vue'
import FilterCard from './FilterCard.vue'
import QueryBox from './QueryBox.vue'
import RelationFilter from './RelationFilter.vue'
import TagEditSheet from './TagEditSheet.vue'
import ChevronIcon from './ui/ChevronIcon.vue'
import FilterChips from './ui/FilterChips.vue'
import FoldToggle from './ui/FoldToggle.vue'
import MultiSelect from './ui/MultiSelect.vue'
import OrderToggle from './ui/OrderToggle.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import WordSearchBox from './WordSearchBox.vue'
const tags = shallowRef<Tag[]>([])
const tagError = shallowRef('')
// Behind a public link there are no tags, save dates or sizes to offer:
// they are the owner's, and the share refuses filtering or sorting by them.
// Nor follows (relations): their accounts reach beyond the share.
const shared = !!shareSlug.value
async function loadTags() {
  // Tags are the admin's alone: a viewer is given none.
  if (shared || !can.organize) return
  try {
    tags.value = await call(client.tags.$get())
    tagError.value = ''
  } catch (e) {
    tagError.value = errorText(e)
  }
}
onMounted(async () => {
  await loadTags()
  absorb()
})
onActivated(loadTags)
const props = defineProps<{
  query: string
  /** One account's own list: its platform and author are given. */
  withinProfile?: boolean
  /**
   * A folder's list: its filter covers posts and accounts alike, and the
   * folder's tab (`tab`) shows one of them, where a home tab's list is one
   * kind by its entity types.
   */
  folder?: boolean
  /**
   * The address query reset returns to, a folder's saved filter; without
   * it, no filter at all.
   */
  reset?: string
  /**
   * From 1000px the controls may go to the sidebar as its filter card (the
   * library's lists, a folder's, a share's), the query box staying here.
   */
  aside?: boolean
  /** The list's count, which the card says at its foot. */
  total?: string
  /**
   * Why the list is empty without being read: two of its conditions
   * exclude each other (`contradictionText`).
   */
  conflict?: string
}>()
const emit = defineEmits<{
  /**
   * What the list shows now; the page puts it in place of its address,
   * so Back never steps through filters.
   */
  search: [query: string]
  /** A tag was renamed, merged into another or deleted. */
  tagsChanged: [change: TagChange]
}>()
/** The one value all of these share, or nothing. */
function only<T extends string>(items: T[]): T | '' {
  return items.length && items.every((item) => item === items[0])
    ? items[0]!
    : ''
}
const ids = (raw: string | null) => (raw ? raw.split(',') : [])
/** Which follows the relations filter takes; none behind a share. */
function relMode(params: URLSearchParams): Rel | '' {
  const rel = params.get('rel')
  return !shared && isRel(rel) ? rel : ''
}
/** A threshold the address sets apart from the default, else 0. */
function relMinParam(params: URLSearchParams): number {
  const count = new Set(params.getAll('rel_of').filter(Boolean)).size
  const min = relMinOf(params.get('rel_min'), count)
  return min === defaultRelMin(count) ? 0 : min
}
function read(query: string) {
  const params = new URLSearchParams(query)
  const types = (params.get('entity_type') || '').split(',').filter(Boolean)
  const platforms = types.map(platformIdOf).filter(isPlatformId)
  // Excluded media and post types have no parameters: `q` says them, and
  // excluded post types read as the others (`takeExclusions`).
  const own = takeExclusions(
    params.get('q') || '',
    (params.get('post_type') || '').split(',').filter(Boolean),
  )
  return {
    /** Tags wanted, any of them unless `tagMode` is `all`. */
    tag: shared ? [] : ids(params.get('tag')),
    tagMode: !shared && params.get('tag_mode') === 'all' ? 'all' : '',
    /** Tags none of which may be there. */
    notTag: shared ? [] : ids(params.get('not_tag')),
    /** The accounts whose follows select, which of them, and how many. */
    relOf: shared ? [] : [...new Set(params.getAll('rel_of').filter(Boolean))],
    rel: relMode(params),
    /** 0 for the default. */
    relMin: shared ? 0 : relMinParam(params),
    /** Post types wanted, any of them; none (or all) for any type. */
    postTypes: selection(POST_TYPES, own.postTypes, []) ?? [],
    authors: params.getAll('author'),
    layout: params.get('layout') === 'album' ? 'album' : '',
    order: params.get('order') || 'desc',
    sort: listSort(params),
    /**
     * The order was named (`sort:` written, or the control used): the box
     * says it and the address keeps it, default or not.
     */
    sortSet: params.has('sort') || params.has('order'),
    q: own.q,
    // Which tab this form belongs to; it rides along.
    entity: params.get('entity_type') || '',
    kind: only(types.map(kindOf)),
    /** The kind a folder holding both shows; it rides along. */
    tab: params.get('tab') || '',
    /** Platforms wanted, any of them; none (or all) for any platform. */
    platforms: selection(PLATFORM_IDS, platforms, []) ?? [],
    media: (params.get('media_type') || '').split(',').filter(Boolean),
    notMedia: own.notMedia,
    visibility: params.get('visibility') || '',
    sensitive: params.get('sensitive') || '',
    /**
     * What the platform now says of it: `deleted`, `suspended`, or a post's
     * `author_deleted`.
     */
    sourceState: params.get('source_state') || '',
    /** Who brought it in: `me` or `not_me`; it rides in `q`. */
    addedBy: shared ? '' : own.addedBy,
    from: (!shared && params.get('from_date')) || '',
    to: (!shared && params.get('to_date')) || '',
    /** A relative range such as `7d`, counted again on every visit. */
    within: (!shared && params.get('saved_within')) || '',
    /** Where its days are counted, when not this browser's zone. */
    zone: (!shared && params.get('tz')) || '',
  }
}
type Form = ReturnType<typeof read>
const form = reactive(read(props.query))
/** The kind of list shown, which decides the controls and default order. */
const shownKind = (f: Form): Kind =>
  f.tab === 'post' || f.tab === 'profile'
    ? f.tab
    : f.kind === 'profile'
      ? 'profile'
      : 'post'
// Authors, media and sensitivity describe posts; an account has none of them.
const posts = computed(() => shownKind(form) === 'post')
/** The order a list of this kind has by default, searching `q` or not. */
const defaultSort = (f: Form, q = f.q) =>
  listSort(new URLSearchParams({ tab: shownKind(f), q }))
/** How the two directions of the chosen order read. */
const orderNames = computed(() => namesOf(form.sort))
/**
 * The entity types the form selects. A home tab's kind is fixed and its
 * posts are the default, left out of the address; a folder covers both
 * kinds, so only a platform names any.
 */
function entityTypes(f: Form) {
  const some = f.platforms.length > 0
  if (props.folder && !some) return ''
  if (!props.folder && f.kind !== 'profile' && !some) return ''
  const kinds: Kind[] = props.folder ? KINDS : f.kind ? [f.kind] : ['post']
  const platforms = some ? f.platforms : PLATFORM_IDS
  return kinds
    .flatMap((kind) => platforms.map((name) => entityType(name, kind)))
    .join(',')
}
const postTypeNames: Record<string, string> = {
  post: '原创',
  quote: '引用',
  repost: '转发',
}
// What a post carries: its media, and an article or a poll beside them.
const mediaNames: Record<string, string> = {
  image: '图片',
  video: '视频',
  text: '纯文字',
  article: '文章',
  poll: '投票',
}
const visibilityNames: Record<string, string> = {
  public: '公开',
  private: '私密',
}
const sensitiveNames: Record<string, string> = {
  contains: '包含敏感内容',
  not_contains: '不含敏感内容',
}
/**
 * Source state as each tab names it, posts deleted, accounts suspended: in
 * full where it stands alone (the summary, a condition's chip), and short
 * under the control's heading 「原站状态」, which says the rest.
 */
const sourceStateNames = computed((): Record<string, string> =>
  posts.value
    ? {
        deleted: '原站已删除的动态',
        suspended: '作者被封禁的动态',
        author_deleted: '作者账号已不存在的动态',
      }
    : { suspended: '被封禁的账号', deleted: '已不存在的账号' },
)
const sourceStateOptions = computed(() => [
  { value: '', label: '全部' },
  ...(posts.value
    ? [
        { value: 'deleted', label: '原站已删除' },
        { value: 'suspended', label: '作者被封禁' },
        { value: 'author_deleted', label: '作者账号已不存在' },
      ]
    : [
        { value: 'suspended', label: '被封禁' },
        { value: 'deleted', label: '已不存在' },
      ]),
])
/**
 * Who brought it into the pool: in full where it stands alone (the summary,
 * a condition's chip), and short under the control's heading 「添加者」.
 */
const addedByNames: Record<string, string> = {
  me: '我采集的',
  not_me: '不是我采集的',
}
const addedByOptions = [
  { value: '', label: '全部' },
  { value: 'me', label: '我' },
  { value: 'not_me', label: '别人' },
]
/** Local calendar day `days` before today, as a date input writes it. */
function daysAgo(days: number) {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return localDay(d)
}
const WITHIN = /^(\d+)d$/
const withinDays = (within: string) => Number(WITHIN.exec(within)?.[1])
const withinLabel = (within: string) => {
  const days = withinDays(within)
  return days === 1 ? '今天' : days > 1 ? `最近${days}天` : ''
}
// Relative: the server counts the days again on every visit, so a folder
// saved with one keeps showing the latest days.
const rangeOptions = computed(() =>
  ['1d', '7d', '30d', form.within]
    .filter((value, i, all) => value && all.indexOf(value) === i)
    .filter((value) => withinLabel(value))
    .map((value) => ({ value, label: withinLabel(value) })),
)
// A native date field fills in today as soon as its picker opens on a phone,
// which would filter the list by accident. The common ranges are one tap, and
// the two fields only appear once a custom range is asked for.
const customRange = shallowRef(false)
const range = computed({
  get() {
    if (customRange.value) return 'custom'
    if (form.within) return form.within
    return form.from || form.to ? 'custom' : ''
  },
  set(value) {
    customRange.value = value === 'custom'
    if (customRange.value) {
      // The fields start at the same days, which stay fixed from now on.
      if (form.within) form.from = daysAgo(withinDays(form.within) - 1)
      form.within = ''
      form.zone = ''
      return
    }
    form.within = value
    form.zone = ''
    form.from = ''
    form.to = ''
  },
})
/** Which list of the page this is (posts, accounts, an account's own), for
    what the page of history keeps of each. */
const listName = props.withinProfile
  ? 'within'
  : listsProfiles(props.query)
    ? 'profile'
    : 'post'
/** The name a folding list (useFold) keeps its state under. */
const foldName = (list: string) => `filters-${list}:${listName}`
// Folded or not as the page of history left it; each list of the page has
// its own.
const open = useEntryState(
  `filters-open:${listName}`,
  !!(
    form.postTypes.length ||
    form.notMedia.length ||
    form.platforms.length ||
    form.tag.length ||
    form.notTag.length ||
    form.relOf.length ||
    form.authors.length ||
    form.media.length ||
    form.visibility ||
    form.sensitive ||
    form.sourceState ||
    form.addedBy ||
    form.from ||
    form.to ||
    form.within
  ),
)
/** The saved dates chosen, in words. */
const savedSummary = computed(
  () =>
    withinLabel(form.within) ||
    (form.from && form.to
      ? `${form.from}至${form.to}`
      : form.from
        ? `${form.from}起`
        : form.to
          ? `${form.to}前`
          : ''),
)
const active = computed(() =>
  [
    form.platforms.map(platformName).join('、'),
    tagSummary.value,
    relationSummary.value,
    choiceSummary(form.media, form.notMedia, mediaNames),
    // Authors are selected by identity; only their names are worth showing.
    form.authors.map((id) => authorNames.value[id] || id).join('、'),
    choiceSummary(form.postTypes, [], postTypeNames),
    visibilityNames[form.visibility],
    sensitiveNames[form.sensitive],
    sourceStateNames.value[form.sourceState],
    addedByNames[form.addedBy],
    savedSummary.value,
    // Terms of the query no control shows.
    hasTerms(form.q) ? '自定义' : '',
  ]
    .filter(Boolean)
    .join(' · '),
)
// --- Basic and advanced ------------------------------------------------------
// The same controls either way. Advanced has the query box; basic a box
// for words alone (WordSearchBox), whose text is searched as words. A list
// whose address brings a query that is more than words shows the query
// box whatever the mode chosen, until a mode is chosen here; a query that
// is more than words keeps it advanced.
const querying = (query: string) => plainWords(read(query).q) === undefined
const forced = shallowRef(querying(props.query))
/** Why the mode chosen cannot be had now, said by the switch. */
const modeNote = shallowRef('')
/** Bumped to draw the switch again when it refuses a choice. */
const modeKey = shallowRef(0)
const mode = computed<FilterMode>({
  get: () => (forced.value ? 'advanced' : filterMode.value),
  set(value) {
    if (value === mode.value) return
    if (value === 'basic' && plainWords(form.q) === undefined) {
      modeNote.value = '查询用到了语法，基本模式只能搜索文字。'
      modeKey.value++
      return
    }
    modeNote.value = ''
    // The words being typed go on into the query box, unsearched yet.
    const typed = value === 'advanced' && words.value !== wordsShown()
    forced.value = false
    filterMode.value = value
    recompose()
    if (typed) boxText.value = compose(words.value)
  },
})
const advanced = computed(() => mode.value === 'advanced')
/** The search's words as the basic box shows them. */
const wordsShown = () => plainWords(form.q) ?? form.q
const words = shallowRef(wordsShown())
watch(
  () => form.q,
  () => {
    words.value = wordsShown()
    modeNote.value = ''
  },
)
/**
 * The search is one link the library lacks (the box opens a saved one,
 * link-search.ts): said over its results, which are those of its words.
 */
const linkMissing = shallowRef(false)
let linkAsked = 0
watch(
  () => form.q,
  async (q) => {
    const asked = ++linkAsked
    linkMissing.value = false
    if (shared || !isLink(q)) return
    try {
      const id = await linkedCollection(q)
      if (asked === linkAsked) linkMissing.value = !id
    } catch {
      // Unsaid: the results are the search's either way.
    }
  },
  { immediate: true },
)
/** Search the basic box's text as words, whatever they look like. */
function searchWords(text: string) {
  form.q = wordsQuery(text)
  words.value = wordsShown()
  search()
}
const without = (list: string[], item: string) =>
  list.filter((value) => value !== item)
/** The conditions set, one chip each in the basic mode, in the summary's order. */
const conditions = computed(() => {
  const found: Condition[] = []
  const add = (key: string, label: string | undefined, remove: () => void) => {
    if (label) found.push({ key, label, remove })
  }
  // A value of a choice that covers everything, as the media's and the
  // authors' are: lifting one wants the others left, the last any.
  for (const id of form.platforms)
    add(
      `platform:${id}`,
      platformName(id),
      () => (form.platforms = without(form.platforms, id)),
    )
  // A tag no longer listed has no name to show, as in the summary.
  for (const id of form.tag)
    add(
      `tag:${id}`,
      tagName(id) && `「${tagName(id)}」`,
      () => (form.tag = without(form.tag, id)),
    )
  for (const id of form.notTag)
    add(
      `not-tag:${id}`,
      tagName(id) && `非「${tagName(id)}」`,
      () => (form.notTag = without(form.notTag, id)),
    )
  if (form.relOf.length && form.rel)
    add('rel', relationSummary.value, () => {
      form.relOf = []
      form.rel = ''
      form.relMin = 0
    })
  for (const value of Object.keys(mediaNames)) {
    if (form.media.includes(value))
      add(
        `media:${value}`,
        mediaNames[value],
        () => (form.media = without(form.media, value)),
      )
    if (form.notMedia.includes(value))
      add(
        `not-media:${value}`,
        `非${mediaNames[value]}`,
        () => (form.notMedia = without(form.notMedia, value)),
      )
  }
  for (const id of form.authors)
    add(
      `author:${id}`,
      authorNames.value[id] || id,
      () => (form.authors = without(form.authors, id)),
    )
  for (const value of form.postTypes)
    add(
      `post-type:${value}`,
      postTypeNames[value],
      () => (form.postTypes = without(form.postTypes, value)),
    )
  add(
    'visibility',
    visibilityNames[form.visibility],
    () => (form.visibility = ''),
  )
  add('sensitive', sensitiveNames[form.sensitive], () => (form.sensitive = ''))
  add(
    'source-state',
    sourceStateNames.value[form.sourceState],
    () => (form.sourceState = ''),
  )
  add('added-by', addedByNames[form.addedBy], () => (form.addedBy = ''))
  add('saved', savedSummary.value, () => (range.value = ''))
  // The words searched, which the basic box says too.
  add('q', form.q.trim() && `搜索：${wordsShown()}`, () => {
    form.q = ''
    search()
  })
  return found
})

function stringify(f: Form) {
  const q = new URLSearchParams()
  for (const [k, v] of [
    // Sets of ids, written in order the way a folder stores them.
    ['tag', f.tag.toSorted().join(',')],
    ['tag_mode', f.tag.length > 1 ? f.tagMode : ''],
    ['not_tag', f.notTag.toSorted().join(',')],
    ['rel', f.relOf.length ? f.rel : ''],
    [
      'rel_min',
      f.rel && f.relOf.length > 1 && f.relMin ? String(f.relMin) : '',
    ],
    // In the chips' order, so one set is one address.
    ['post_type', (selection(POST_TYPES, f.postTypes, []) ?? []).join(',')],
    ['q', joinQuery(f.q, exclusionTerms(f))],
    ['layout', f.layout],
    ['tab', f.tab],
    // The default order stays out of the address unless it was named;
    // relevance is the default and only means something while searching.
    [
      'sort',
      f.sortSet
        ? f.sort === 'relevance' && !f.q.trim()
          ? ''
          : f.sort
        : f.sort === defaultSort(f) || f.sort === 'relevance'
          ? ''
          : f.sort,
    ],
    // Relevance has no direction.
    ['order', f.order === 'desc' || f.sort === 'relevance' ? '' : f.order],
    ['media_type', f.media.join(',')],
    ['visibility', f.visibility],
    ['sensitive', f.sensitive],
    ['source_state', f.sourceState],
    ['from_date', f.from],
    ['to_date', f.to],
    ['saved_within', f.within],
    ['tz', f.within ? f.zone : ''],
    ['entity_type', entityTypes(f)],
  ])
    if (v) q.set(k, v)
  for (const author of f.authors) q.append('author', author)
  if (f.rel) for (const key of f.relOf) q.append('rel_of', key)
  return q.toString()
}
const build = () => stringify(form)
/** The last query this component and its parent agree on, canonicalised so
    neither the auto-search watcher nor the `query` sync can echo one back —
    the router may re-encode or reorder what we emitted. */
let settled = build()
/** Whether the list shown searches; relevance sort is offered only then. */
const searching = shallowRef(searches(settled))
/** A range the user is still halfway through typing is not a filter yet. */
const usable = () => !form.from || !form.to || !(form.from > form.to)
/**
 * Show what the form says; `to`, on the other tab of a home or share list,
 * which carries it there as its tab does (`onTab`). `ordered`: the order a
 * submitted query gave (its `sort:`, none for the default), set as it is.
 */
function search(to?: Kind, ordered?: { sort?: string; order?: string }) {
  if (!usable()) return
  // Starting or ending a search moves a default order to the new default;
  // an order named stays, and one the box gave is set as it is.
  const before = new URLSearchParams(settled).get('q') || ''
  if (!ordered && form.sort === 'relevance' && !form.q.trim()) {
    form.sort = defaultSort(form)
    form.sortSet = false
  } else if (
    !ordered &&
    !form.sortSet &&
    form.sort === defaultSort(form, before)
  )
    form.sort = defaultSort(form)
  const query = build()
  if (to) {
    const moved = onTab(query, to)
    const shown = ordered ? withOrder(moved, ordered) : moved
    emit('search', shown)
    // This tab stays as it was until the address shows the other.
    restore()
    return shown
  }
  searching.value = searches(query)
  recompose()
  if (query === settled) return query
  settled = query
  emit('search', query)
  return query
}

// --- The query box ----------------------------------------------------------
// The box shows the whole query: the search's own terms (`q`) and the
// controls' as terms. Submitted, each term a control says goes to it and
// the rest stays the search's, so the box and the controls are one list
// either way. Behind a share too, read in a share's sight.
/** A share's profile whose attached posts the list shows, if it is one. */
const relatedTo = computed(
  () => new URLSearchParams(props.query).get('related_to') || '',
)
const tagName = (id: string) => tags.value.find((tag) => tag.id === id)?.name
const tagId = (ref: string) =>
  tags.value.find((tag) => tag.id === ref.toLowerCase() || tag.name === ref)?.id
/** The terms the box writes for authors (`from:@alice`), by key. */
const authorTerms = shallowRef<Record<string, string>>({})
const authorKeyOf = (term: string) =>
  Object.entries(authorTerms.value).find(([, t]) => t === term)?.[0]
const compose = (q = form.q) =>
  composeQuery(
    q,
    form,
    { tagName, authorTerm: (key) => authorTerms.value[key] },
    [sortTerm(form.sort, form.order, defaultSort(form, q), form.sortSet)],
  )
/**
 * Why the order a submitted `sort:` named is not the list's: said for the
 * address it was submitted to (`noteFor`), gone once the list is another.
 */
const sortNote = shallowRef('')
let noteFor = ''
function noteSort(note: string, query: string | undefined) {
  sortNote.value = note
  noteFor = query ?? ''
}
/** The same address, however the router encodes or orders it. */
function sameAddress(a: string, b: string) {
  const [x, y] = [new URLSearchParams(a), new URLSearchParams(b)]
  x.sort()
  y.sort()
  return x.toString() === y.toString()
}
/** The order a submitted `sort:` gives a list of this kind and `q`. */
const sortOf = (term: SortTerm | undefined, kind: Kind, q: string) =>
  submittedSort(term, { kind, searching: searchesWords(q), shared })
/** The `sort:` values the list a query in the box would show takes. */
function sortCompletions(key: string, rest: string) {
  if (key !== 'sort') return undefined
  const kind = (!props.withinProfile && takeKind(rest)?.kind) || shownKind(form)
  return sortValues({ kind, searching: searchesWords(rest), shared })
}
/** The sort control and its direction, as the user sets them: named. */
const sortModel = computed({
  get: () => form.sort,
  set(sort: string) {
    form.sort = sort
    form.sortSet = true
  },
})
const orderModel = computed({
  get: () => form.order,
  set(order: string) {
    form.order = order
    form.sortSet = true
  },
})
const boxText = shallowRef(compose())
/** What the box was last given; anything else there is being typed. */
let composed = boxText.value
function recompose() {
  composed = compose()
  boxText.value = composed
}
// Tags read by name and authors by handle once they are known, unless the
// box is being edited.
watch([tags, authorTerms], () => {
  if (boxText.value === composed) recompose()
})
const NO_CONTROLS = {
  platforms: [],
  tag: [],
  tagMode: '',
  notTag: [],
  relOf: [],
  rel: '',
  relMin: 0,
  postTypes: [],
  authors: [],
  media: [],
  notMedia: [],
  visibility: '',
  sensitive: '',
  sourceState: '',
  addedBy: '',
  from: '',
  to: '',
  within: '',
  zone: '',
} as const
function submitQuery(text: string) {
  if (readQuery(text).error) return
  // Posts or accounts is the tab's to say, never the query's: its terms
  // go, and the tab they ask for opens. One account's list has no tabs.
  const taken = props.withinProfile ? undefined : takeKind(text)
  const { node } = readQuery(taken ? taken.q : text)
  const { controls, q, sort } = splitQuery(node, tagId, authorKeyOf)
  const kind = taken?.kind
  const switched = !!kind && kind !== shownKind(form)
  Object.assign(form, structuredClone(NO_CONTROLS), controls, { q })
  customRange.value = !form.within && !!(form.from || form.to)
  // The box shows the order as `sort:` unless it is the default: without
  // one, the list's default order; one the list cannot take is said and
  // left for it.
  const order = sortOf(sort, kind ?? shownKind(form), q)
  form.sortSet = !!order.sort
  // A home or share list's tab is its entity types, and the order is set
  // on the tab it opens; a folder's tab is its own.
  if (switched && !props.folder) {
    noteSort(order.note, search(kind, order))
    return
  }
  if (switched) form.tab = kind
  form.sort = order.sort ?? defaultSort(form)
  form.order = order.sort ? order.order! : 'desc'
  noteSort(order.note, search(undefined, order))
}
/** The form as the list shown has it. */
function restore() {
  Object.assign(form, read(props.query))
  customRange.value = !form.within && !!(form.from || form.to)
  settled = build()
  searching.value = searches(settled)
  recompose()
}
/**
 * A query that arrives whole (from the sidebar, a link) moves its terms to
 * the controls that say them, in place of the address it came with. Not in
 * a folder, whose saved query is shown as it was saved; its `sort:` moves
 * everywhere, over the address's order, as the server reads it.
 */
function absorb() {
  const whole = readQuery(form.q)
  if (whole.error || !whole.node) return
  const { node, sort } = withoutSort(whole.node)
  let note = ''
  if (sort) {
    form.q = printQuery(node)
    const order = sortOf(sort, shownKind(form), form.q)
    note = order.note
    form.sortSet = !!order.sort
    form.sort = order.sort ?? defaultSort(form)
    form.order = order.order ?? 'desc'
  }
  const split = props.folder ? undefined : splitQuery(node, tagId, authorKeyOf)
  const fields = Object.keys(split?.controls ?? {}) as (keyof Controls)[]
  // Only into controls the address leaves empty.
  const empty = (value: unknown) =>
    Array.isArray(value) ? !value.length : !value
  const moved =
    !!split && !!fields.length && fields.every((field) => empty(form[field]))
  if (!moved && !sort) return
  if (moved) {
    Object.assign(form, split.controls, { q: split.q })
    if (form.from || form.to) customRange.value = true
  }
  // The query box was there for terms the controls now say: with words
  // alone left (`-platform:x` read as the other platforms), the mode
  // chosen holds again.
  if (forced.value) forced.value = plainWords(form.q) === undefined
  const query = build()
  settled = query
  searching.value = searches(query)
  recompose()
  if (sort) noteSort(note, query)
  emit('search', query)
}
function clear() {
  const { layout, entity, tab } = form
  // A folder's filters return to what it saved, elsewhere to none.
  const q = new URLSearchParams(props.reset ?? '')
  q.delete('layout')
  q.delete('tab')
  if (layout) q.set('layout', layout)
  if (tab) q.set('tab', tab)
  // A home tab keeps its kind; a folder's is its tab.
  if (!props.folder && listsProfiles(`entity_type=${entity}`))
    q.set('entity_type', PROFILE_TYPES)
  Object.assign(form, read(q.toString()))
  customRange.value = !form.within && !!(form.from || form.to)
  settled = build()
  searching.value = searches(settled)
  recompose()
  emit('search', q.toString())
}
/** The tab, the layout and the account a list belongs to are not filters:
    they alone leave nothing to clear. */
const clearable = computed(() => {
  // In a folder: anything other than what it saved.
  if (props.reset !== undefined)
    return folderFilter(props.query) !== folderFilter(props.reset)
  const q = new URLSearchParams(props.query)
  if (!props.folder) q.delete('entity_type')
  q.delete('layout')
  q.delete('tab')
  q.delete('related_to')
  return !!form.platforms.length || [...q.values()].some(Boolean)
})
// Every discrete control applies itself; only the keyword box waits for Enter.
watch(
  () => [
    form.kind,
    form.platforms.join(','),
    form.postTypes.join(','),
    form.tag.join(','),
    form.tagMode,
    form.notTag.join(','),
    form.relOf.join('\n'),
    form.rel,
    form.relMin,
    form.sort,
    form.order,
    form.visibility,
    form.sensitive,
    form.sourceState,
    form.addedBy,
    form.from,
    form.to,
    form.within,
    form.media.join(','),
    form.notMedia.join(','),
    JSON.stringify(form.authors),
  ],
  () => search(),
)
// Back/forward (and any other outside change) rewrites the form. `settled`
// already holds whatever we emitted, so our own queries never round-trip.
watch(
  () => props.query,
  (query) => {
    // A note on an order is the list's it was given for, never another's.
    if (!sameAddress(query, noteFor)) noteSort('', '')
    const incoming = read(query)
    if (stringify(incoming) === settled) return
    settled = stringify(incoming)
    forced.value = querying(query)
    searching.value = searches(settled)
    Object.assign(form, incoming)
    if (incoming.within || (!incoming.from && !incoming.to))
      customRange.value = false
    recompose()
    absorb()
  },
)
// Authors come a page at a time, most saved posts first, and the search runs
// on the server: a large library has thousands of them.
const authors = shallowRef<Author[]>([])
const authorQuery = shallowRef('')
const authorsNext = shallowRef('')
const authorError = shallowRef('')
const authorsLoading = shallowRef(false)
const authorsLoaded = shallowRef(false)
/** Names of every author seen, so a selection reads by name. */
const authorNames = shallowRef<Record<string, string>>({})
const wantsAuthors = () => posts.value && !props.withinProfile
const controller = new AbortController()
onUnmounted(() => controller.abort())
function remember(items: Author[]) {
  const terms = items.filter(
    (a) => a.term && authorTerms.value[a.id] !== a.term,
  )
  if (terms.length)
    authorTerms.value = {
      ...authorTerms.value,
      ...Object.fromEntries(terms.map((a) => [a.id, a.term!])),
    }
  const fresh = items.filter((a) => authorNames.value[a.id] !== a.name)
  if (fresh.length)
    authorNames.value = {
      ...authorNames.value,
      ...Object.fromEntries(fresh.map((a) => [a.id, a.name || a.id])),
    }
}
let authorRequest = 0
async function loadAuthors(more = false) {
  const request = ++authorRequest
  authorsLoading.value = true
  authorError.value = ''
  try {
    const data = await readAuthors(
      {
        q: authorQuery.value.trim() || undefined,
        cursor: more ? authorsNext.value : undefined,
      },
      controller.signal,
    )
    // A newer search superseded this one.
    if (request !== authorRequest) return
    remember(data.items)
    authors.value = more ? [...authors.value, ...data.items] : data.items
    authorsNext.value = data.next_cursor ?? ''
    authorsLoaded.value = true
  } catch (error) {
    if (request === authorRequest && !controller.signal.aborted)
      authorError.value = errorText(error)
  } finally {
    if (request === authorRequest) authorsLoading.value = false
  }
}
// Only once the author list is opened: most visits to the panel never do.
function openAuthors() {
  if (!authorsLoaded.value && !authorsLoading.value) void loadAuthors()
}
let searchTimer: ReturnType<typeof setTimeout> | undefined
onUnmounted(() => clearTimeout(searchTimer))
function searchAuthors(query: string) {
  authorQuery.value = query
  clearTimeout(searchTimer)
  searchTimer = setTimeout(loadAuthors, 250)
}
// A selection from the address (a reload, a shared link) needs its names
// even while the panel is closed: the summary shows them.
watch(
  () => form.authors,
  async (ids) => {
    const missing = ids.filter((id) => !(id in authorNames.value))
    if (!missing.length || !wantsAuthors()) return
    try {
      remember(
        (await readAuthors({ author: missing }, controller.signal)).items,
      )
    } catch {
      // The ids stand in for names.
    }
  },
  { immediate: true },
)
// Two accounts may share a display name, so the label is never the value.
// Selected authors beyond the loaded page stay listed so they can be undone.
const authorOptions = computed(() => {
  const options = authors.value.map((author) => ({
    value: author.id,
    label: author.name || author.id,
    detail: String(author.count),
  }))
  if (!authorQuery.value.trim())
    for (const id of form.authors)
      if (!authors.value.some((author) => author.id === id))
        options.push({
          value: id,
          label: authorNames.value[id] || id,
          detail: '',
        })
  return options
})
const choices = (names: Record<string, string>) =>
  Object.entries(names).map(([id, name]) => ({ id, name }))
const mediaOptions = choices(mediaNames)
const postTypeOptions = choices(postTypeNames)
const platformOptions = PLATFORMS.map(({ id, name, icon }) => ({
  id,
  name,
  icon,
}))
// Tags are managed where they are picked: each chip opens its editor.
const managing = shallowRef(false)
const editing = shallowRef<Tag>()

// --- The sidebar's filter card -------------------------------------------------
// The same form, its controls in the sidebar while it has room and a place
// for them, and only for the list shown: a list kept alive but hidden
// takes its card back, so the next one shown puts its own there.
const sidebarRoom = hasSidebar
const shown = shallowRef(true)
onActivated(() => (shown.value = true))
onDeactivated(() => (shown.value = false))
const slotTarget = computed(() => filterSlot.value)
const inAside = computed(
  () => !!props.aside && sidebarRoom.value && shown.value && !!slotTarget.value,
)
const card = Symbol('filters')
watch(inAside, (now) => placeFilterCard(card, now), { immediate: true })
onUnmounted(() => placeFilterCard(card, false))
async function tagChanged(change: TagChange) {
  editing.value = undefined
  emit('tagsChanged', change)
  await loadTags()
  if (!tags.value.length) managing.value = false
  // A filter on a tag merged away follows it; on a deleted one, it goes.
  const swap = (list: string[]) => [
    ...new Set(
      list.flatMap((id) =>
        id !== change.from ? [id] : change.to ? [change.to.id] : [],
      ),
    ),
  ]
  const tag = swap(form.tag)
  const notTag = swap(form.notTag).filter((id) => !tag.includes(id))
  if (tag.join() !== form.tag.join()) form.tag = tag
  if (notTag.join() !== form.notTag.join()) form.notTag = notTag
}
/** Choices wanted and excluded in the chips' order, with excluded items prefixed as not-X. */
const choiceSummary = (
  wanted: string[],
  excluded: string[],
  names: Record<string, string>,
) => {
  const values = Object.keys(names)
  return [
    ...values.filter((v) => wanted.includes(v)).map((v) => names[v]),
    ...values.filter((v) => excluded.includes(v)).map((v) => `非${names[v]}`),
  ].join('、')
}
/** The relations filter in words, from its section, which knows the names. */
const relationSummary = shallowRef('')
/** Tags read by name; one no longer listed has none to show. */
const tagSummary = computed(() => {
  // In corner brackets, so a name reads apart from the words around it.
  const wanted = form.tag
    .map(tagName)
    .filter(Boolean)
    .map((name) => `「${name}」`)
  return [
    wanted.join(form.tagMode === 'all' ? ' 且 ' : '、'),
    ...form.notTag
      .map(tagName)
      .filter(Boolean)
      .map((name) => `非「${name}」`),
  ]
    .filter(Boolean)
    .join('、')
})
const queryBox = useTemplateRef('queryBox')
provide(FILTER_CARD, {
  form,
  posts,
  shared,
  withinProfile: computed(() => !!props.withinProfile),
  searching,
  orderNames,
  sortModel,
  orderModel,
  tags,
  tagError,
  loadTags,
  managing,
  toggleManaging: () => (managing.value = !managing.value),
  editTag: (tag) => (editing.value = tag),
  authors: {
    options: computed(() => authorOptions.value),
    names: authorNames,
    loading: authorsLoading,
    more: computed(() => !!authorsNext.value),
    error: authorError,
    open: openAuthors,
    search: searchAuthors,
    load: loadAuthors,
  },
  mediaOptions,
  postTypeOptions,
  platformOptions,
  range,
  rangeOptions,
  sourceStateOptions,
  addedByOptions,
  relationSummary,
  clearable,
  clear,
  total: computed(() => props.total ?? ''),
  // The query box's help, in the column, where the box is.
  openHelp: () => queryBox.value?.openHelp(),
  mode,
  modeNote,
  modeKey,
  conditions,
  conflict: computed(() => props.conflict ?? ''),
  foldName,
})
// Editing tags lists them all as choosing them does, folded the same way.
const tagEdit = useTemplateRef<HTMLElement>('tagEdit')
const tagEditFold = useFold(tagEdit, foldName('tag-edit'), () => tags.value)
// A native picker in the panel's rows: the chevron owns a reserved gutter,
// so no arrow ever crowds its own label.
const OPTION =
  'relative min-h-11 flex items-center justify-between gap-3 whitespace-nowrap px-inset py-0.5 text-15'
// The rows that open a picker shade under a pointer or a finger.
const OPTION_BUTTON = `${OPTION} pressable`
const PICKER = 'relative min-w-0 max-w-[60%] inline-flex items-center'
const PICKER_FIELD =
  'min-h-9 min-w-0 max-w-full appearance-none border-0 bg-transparent pr-6.5 text-right text-15 text-link'
const DATE_FIELD =
  'min-h-9 min-w-0 border-0 bg-transparent text-right text-15 text-link flex-[0_1_8.5em]'
const CHEVRON = 'pointer-events-none absolute right-0 top-1/2 -translate-y-1/2'
// The sort pickers show their value at the line's size.
const SORT_PICKER =
  'sort-select relative min-h-10 min-w-0 inline-flex items-center pr-6.5 text-link'
// The native picker, invisible, covers the value it shows.
const SORT_FIELD =
  'absolute inset-0 w-full max-w-full cursor-pointer appearance-none border-0 bg-transparent pr-6.5 text-link opacity-0'
// The rows of segments line up: each label as wide as the longest
// (作者可见性, five characters of the row's 15px text), the segments the
// rest of the row.
const SEGMENTS_LABEL = 'w-18.75 flex-none'
const SEGMENTS = 'min-w-0 flex-1'
const VISIBILITIES = [
  { value: '', label: '全部' },
  { value: 'public', label: '公开' },
  { value: 'private', label: '私密' },
]
// As the sidebar's card names them: 「不含」 fits a segment.
const SENSITIVITIES = [
  { value: '', label: '全部' },
  { value: 'contains', label: '包含' },
  { value: 'not_contains', label: '不含' },
]
const HINT = 'm-0 px-inset pb-2.5 text-12 leading-[1.5] text-subtle'
const TAG_FILTER = 'px-inset pb-3 pt-2.5'
const TAG_TITLE = 'mb-2 mt-0 flex items-center justify-between text-15'
const MODE_SPAN =
  'block min-w-14 rounded-[0.4375rem] px-3 py-1.25 text-center text-13 peer-checked:(bg-card font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.12)]) peer-focus-visible:[outline:2px_solid_var(--link)] peer-focus-visible:outline-offset-1'
// The contradiction: no list can come of these conditions.
const CONFLICT = 'm-0 px-1 text-13 leading-[1.5] text-destructive'
const MODE_INPUT =
  'peer absolute m-0 size-px overflow-hidden [clip-path:inset(50%)]'
</script>

<template>
  <form class="filters px-gutter pb-1 pt-2" @submit.prevent="search()">
    <!-- The advanced mode's; behind a share too, in a share's sight. -->
    <template v-if="advanced">
      <QueryBox
        ref="queryBox"
        v-model="boxText"
        :related-to="relatedTo"
        :values="sortCompletions"
        @submit="submitQuery"
      />
      <!-- Where the query is written, which can say it otherwise. -->
      <p v-if="conflict" :class="CONFLICT" class="mt-1.5" role="status">
        {{ conflict }}
      </p>
      <p
        v-if="sortNote"
        class="text-subtle mx-0.5 mb-0 mt-1 text-13"
        role="status"
      >
        {{ sortNote }}
      </p>
    </template>
    <WordSearchBox
      v-else
      v-model="words"
      @submit="searchWords"
      @advanced="mode = 'advanced'"
    />
    <!-- As the query box's own notes under it. -->
    <p
      v-if="linkMissing"
      class="text-subtle mx-0.5 mb-0 mt-1 text-13"
      role="status"
    >
      {{ NOT_SAVED }}
    </p>
    <!-- Beside the sidebar the controls are its filter card (below). -->
    <template v-if="!inAside">
      <!-- Filter summary and sort share one line; the sort pickers are named
         by their own values, so they need no visible label. -->
      <div
        class="toggles mt-2 flex gap-2 min-h-10 whitespace-nowrap items-center text-14"
      >
        <button
          type="button"
          class="text-link px-1 flex min-h-10 min-w-0 items-center"
          :aria-expanded="open"
          @click="open = !open"
        >
          筛选
          <ChevronIcon :open="open" />
        </button>
        <button
          v-if="clearable"
          type="button"
          class="text-subtle px-1 flex flex-none min-h-10 min-w-0 items-center"
          @click="clear"
        >
          {{ reset === undefined ? '清除' : '重置' }}
        </button>
        <!-- Each picker shows its value at the line's size; the select over
             it keeps 16px, under which iOS zooms the page on focus. -->
        <span class="ml-auto flex flex-none gap-2"
          ><span :class="SORT_PICKER"
            ><span class="sort-value" aria-hidden="true">{{
              SORT_NAMES[form.sort] ?? form.sort
            }}</span
            ><select v-model="sortModel" :class="SORT_FIELD" aria-label="排序">
              <option v-if="searching" value="relevance">相关度</option>
              <option v-if="posts" value="published">发布时间</option>
              <option v-if="!shared" value="saved">添加时间</option>
              <option value="updated">更新时间</option>
              <option v-if="!shared" value="storage">存储空间</option>
              <template v-if="!posts">
                <option value="followers">粉丝数</option>
                <option value="following">关注数</option>
              </template></select
            ><ChevronIcon :class="CHEVRON" /></span
          ><OrderToggle
            v-if="form.sort !== 'relevance'"
            v-model="orderModel"
            class="text-link px-1 rounded-md pressable min-h-10"
            :names="orderNames"
        /></span>
      </div>
      <!-- On its own line: beside the sort pickers a phone has room for a
         word or two of it. -->
      <p
        v-if="advanced && active"
        class="filter-summary text-subtle leading-[1.5] mb-1.5 mt-1 px-1 [overflow-wrap:anywhere] text-13"
      >
        {{ active }}
      </p>
      <template v-if="!advanced">
        <ConditionChips
          v-if="conditions.length"
          class="mb-1.5 mt-2"
          :conditions="conditions"
        />
        <p v-if="conflict" :class="CONFLICT" class="mb-1.5 mt-1" role="status">
          {{ conflict }}
        </p>
      </template>
      <div
        v-show="open"
        class="panel mt-2 card-surface overflow-hidden [&>*]:relative [&>*+*]:before:(bg-separator h-px content-empty left-inset right-0 top-0 absolute)"
      >
        <div :class="OPTION">
          模式<SegmentedControl
            :key="modeKey"
            v-model="mode"
            class="w-32"
            label="筛选模式"
            :options="FILTER_MODES"
          />
        </div>
        <p v-if="modeNote" :class="HINT" class="pt-2.5" role="status">
          {{ modeNote }}
        </p>
        <!-- Each item is on one platform: any of those chosen, all of them
             none. -->
        <div v-if="!withinProfile" :class="TAG_FILTER">
          <p :class="TAG_TITLE">平台</p>
          <FilterChips
            v-model:include="form.platforms"
            label="平台"
            exhaustive
            :options="platformOptions"
          />
        </div>
        <!-- Tags are your own vocabulary, so they get the same chips as in the
           collection itself, not a picker that hides them. A tap wants a
           tag, a second excludes it, a third lets it go. -->
        <div v-if="tags.length || tagError" :class="TAG_FILTER">
          <p :class="TAG_TITLE">
            标签<button
              v-if="tags.length"
              type="button"
              class="text-link px-1 min-h-8 text-14"
              :aria-pressed="managing"
              @click="managing = !managing"
            >
              {{ managing ? '完成' : '编辑' }}
            </button>
          </p>
          <template v-if="managing">
            <div
              ref="tagEdit"
              class="px-1 py-1.5 flex flex-wrap gap-2 -mx-1 -my-1.5"
              :style="tagEditFold.style.value"
              role="group"
              aria-label="编辑标签"
              @focusin="tagEditFold.reveal"
            >
              <button
                v-for="tag in tags"
                :key="tag.id"
                type="button"
                class="leading-[1.3] px-3.25 py-1.5 text-start rounded-full bg-fill inline-flex gap-1.5 max-w-full min-h-8.5 [overflow-wrap:anywhere] items-center text-14"
                :aria-label="`编辑标签「${tag.name}」`"
                @click="editing = tag"
              >
                {{ tag.name
                }}<span
                  class="i-lucide-pencil text-subtle size-3.5"
                  aria-hidden="true"
                />
              </button>
            </div>
            <FoldToggle
              v-if="tagEditFold.overflows.value"
              :expanded="tagEditFold.expanded.value"
              :count="tags.length"
              @toggle="tagEditFold.toggle"
            />
          </template>
          <template v-else-if="tags.length">
            <FilterChips
              v-model:include="form.tag"
              v-model:exclude="form.notTag"
              label="标签筛选"
              :options="tags"
              :fold="foldName('tags')"
            />
            <!-- How several wanted tags combine; one needs no choice. -->
            <div
              v-if="form.tag.length > 1"
              class="mt-3 p-0.5 rounded-[0.5625rem] bg-fill inline-flex gap-0.5"
              role="radiogroup"
              aria-label="标签匹配方式"
            >
              <label class="cursor-pointer relative"
                ><input
                  v-model="form.tagMode"
                  :class="MODE_INPUT"
                  type="radio"
                  value=""
                /><span :class="MODE_SPAN">任一</span></label
              ><label class="cursor-pointer relative"
                ><input
                  v-model="form.tagMode"
                  :class="MODE_INPUT"
                  type="radio"
                  value="all"
                /><span :class="MODE_SPAN">全部</span></label
              >
            </div>
          </template>
          <p
            v-if="tagError"
            class="text-subtle leading-[1.5] mb-0 mt-2.5 text-13"
            role="alert"
          >
            {{ tagError }}
            <button type="button" class="text-link min-h-8" @click="loadTags">
              重试
            </button>
          </p>
        </div>
        <RelationFilter
          v-if="!shared"
          v-model:rel-of="form.relOf"
          v-model:rel="form.rel"
          v-model:rel-min="form.relMin"
          :fold="foldName('relations')"
          @summary="(text) => (relationSummary = text)"
        />
        <template v-if="posts">
          <MultiSelect
            v-if="!withinProfile"
            v-model="form.authors"
            label="作者"
            remote
            :options="authorOptions"
            :names="authorNames"
            :loading="authorsLoading"
            :more="!!authorsNext"
            @open="openAuthors"
            @search="searchAuthors"
            @more="loadAuthors(true)"
          />
          <p v-if="!withinProfile && authorError" :class="HINT" role="alert">
            {{ authorError }}
            <button
              type="button"
              class="text-link min-h-8"
              @click="loadAuthors()"
            >
              重试
            </button>
          </p>
          <!-- What a post carries, media and articles and polls: chips as
               the tags', so one can be excluded too. -->
          <div :class="TAG_FILTER">
            <p :class="TAG_TITLE">内容</p>
            <FilterChips
              v-model:include="form.media"
              v-model:exclude="form.notMedia"
              label="内容"
              :options="mediaOptions"
            />
          </div>
          <!-- A post is one type only, so not one is the others. -->
          <div :class="TAG_FILTER">
            <p :class="TAG_TITLE">动态类型</p>
            <FilterChips
              v-model:include="form.postTypes"
              label="动态类型"
              exhaustive
              :options="postTypeOptions"
            />
          </div>
        </template>
        <!-- These three have a few values each, all in view as segments,
             as the sidebar's card has them. -->
        <div :class="OPTION">
          <span :class="SEGMENTS_LABEL">{{
            posts ? '作者可见性' : '可见性'
          }}</span><SegmentedControl
            v-model="form.visibility"
            :class="SEGMENTS"
            :label="posts ? '作者可见性' : '可见性'"
            :options="VISIBILITIES"
          />
        </div>
        <div v-if="posts" :class="OPTION">
          <span :class="SEGMENTS_LABEL">敏感内容</span
          ><SegmentedControl
            v-model="form.sensitive"
            :class="SEGMENTS"
            label="敏感内容"
            :options="SENSITIVITIES"
          />
        </div>
        <!-- Public on the platform, so a share filters by it too. A picker
             as the date's: four choices with their full names would crowd
             a row of segments. -->
        <label :class="OPTION_BUTTON"
          >原站状态<span :class="PICKER"
            ><select
              v-model="form.sourceState"
              :class="PICKER_FIELD"
              aria-label="原站状态"
            >
              <option
                v-for="option in sourceStateOptions"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option></select
            ><ChevronIcon :class="CHEVRON" /></span
        ></label>
        <!-- What one brought into the pool (Q129): only oneself. -->
        <div v-if="!shared" :class="OPTION">
          <span :class="SEGMENTS_LABEL">添加者</span
          ><SegmentedControl
            v-model="form.addedBy"
            :class="SEGMENTS"
            label="添加者"
            :options="addedByOptions"
          />
        </div>
        <label v-if="!shared" :class="OPTION_BUTTON"
          >收藏日期<span :class="PICKER"
            ><select
              v-model="range"
              :class="PICKER_FIELD"
              aria-label="收藏日期"
            >
              <option value="">全部</option>
              <option
                v-for="option in rangeOptions"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
              <option value="custom">自定义</option></select
            ><ChevronIcon :class="CHEVRON" /></span
        ></label>
        <div
          v-if="range === 'custom'"
          :class="OPTION"
          class="flex-wrap gap-y-0"
          role="group"
          aria-label="自定义收藏日期"
        >
          起止日期<span
            class="text-subtle flex flex-[1_0_15.5em] gap-1 min-w-0 items-center justify-end"
            ><input
              v-model="form.from"
              :class="DATE_FIELD"
              type="date"
              aria-label="收藏开始日期" /><span aria-hidden="true">–</span
            ><input
              v-model="form.to"
              :class="DATE_FIELD"
              type="date"
              :min="form.from"
              aria-label="收藏结束日期"
          /></span>
        </div>
      </div>
    </template>
  </form>
  <Teleport v-if="inAside" :to="slotTarget"><FilterCard /></Teleport>
  <!-- Only while editing: most lists never manage their tags. -->
  <TagEditSheet
    v-if="managing"
    :tag="editing"
    :tags="tags"
    @changed="tagChanged"
    @close="editing = undefined"
  />
</template>

<style scoped>
/* The focus ring of a sort picker follows the whole value it shows, which
   `:has()` finds from the picker underneath. */
.sort-select:has(select:focus-visible) {
  outline: 2px solid var(--link);
  outline-offset: 2px;
  border-radius: 0.375rem;
}
</style>
