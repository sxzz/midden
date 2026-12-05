import type { Tag } from './api'
import type { FilterMode } from './filter-mode'
import type { Rel } from './relation-filter'
import type { ComputedRef, InjectionKey, Ref, WritableComputedRef } from 'vue'

/** One condition of a list's filters, as the basic mode's chips show it. */
export interface Condition {
  key: string
  label: string
  /** Lift this condition alone. */
  remove: () => void
}

/**
 * What the sidebar's filter card (FilterCard) shows and changes: the list's
 * own filter form and its helpers, provided by CollectionFilters, which
 * keeps the one form behind both the card and the query box. The card
 * changes the form in place and the form applies itself, as the narrow
 * panel's controls do.
 */
export interface FilterCardContext {
  form: {
    /** Any of these; none for any type. */
    postTypes: string[]
    media: string[]
    notMedia: string[]
    authors: string[]
    tag: string[]
    notTag: string[]
    tagMode: string
    relOf: string[]
    rel: Rel | ''
    relMin: number
    /** Any of these; none for any platform. */
    platforms: string[]
    visibility: string
    sensitive: string
    sourceState: string
    addedBy: string
    from: string
    to: string
    sort: string
    order: string
  }
  /** A list of posts rather than accounts. */
  posts: ComputedRef<boolean>
  /** Behind a public link: none of the owner's own filters. */
  shared: boolean
  withinProfile: ComputedRef<boolean>
  searching: Ref<boolean>
  orderNames: ComputedRef<{ desc: string; asc: string }>
  /** The sort control and its direction, as the user sets them. */
  sortModel: WritableComputedRef<string>
  orderModel: WritableComputedRef<string>
  tags: Ref<Tag[]>
  tagError: Ref<string>
  loadTags: () => void
  managing: Ref<boolean>
  toggleManaging: () => void
  editTag: (tag: Tag) => void
  authors: {
    options: ComputedRef<{ value: string; label: string; detail?: string }[]>
    names: Ref<Record<string, string>>
    loading: Ref<boolean>
    more: ComputedRef<boolean>
    error: Ref<string>
    open: () => void
    search: (query: string) => void
    load: (more?: boolean) => void
  }
  mediaOptions: { id: string; name: string }[]
  postTypeOptions: { id: string; name: string }[]
  /** The platforms with their logos, for the platform chips. */
  platformOptions: { id: string; name: string; icon: string }[]
  range: WritableComputedRef<string>
  rangeOptions: ComputedRef<{ value: string; label: string }[]>
  /** The source states as the control names them, `全部` first. */
  sourceStateOptions: ComputedRef<{ value: string; label: string }[]>
  /** Who brought it in, `全部` first: 「我采集的」 and its opposite. */
  addedByOptions: { value: string; label: string }[]
  relationSummary: Ref<string>
  /** Anything to reset. */
  clearable: ComputedRef<boolean>
  clear: () => void
  /** The list's count, as the column would say it. */
  total: ComputedRef<string>
  /** Open the query box's syntax help. */
  openHelp: () => void
  /** Basic or advanced, as the list shows its filters now. */
  mode: WritableComputedRef<FilterMode>
  /** Why the mode chosen cannot be had now; empty when it can. */
  modeNote: Ref<string>
  /** Changes when the switch refused a choice and is drawn again. */
  modeKey: Ref<number>
  /** The conditions set, one by one, for the basic mode's chips. */
  conditions: ComputedRef<Condition[]>
  /** Why the list is empty without being read: two conditions exclude each other. */
  conflict: ComputedRef<string>
  /** The name a folding list of the card keeps its state under (useFold). */
  foldName: (list: 'tags' | 'relations') => string
}

export const FILTER_CARD: InjectionKey<FilterCardContext> = Symbol('filters')
