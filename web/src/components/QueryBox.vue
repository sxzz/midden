<script setup vapor lang="ts">
// The search box: a query of the query language (`query.ts`), read as it
// is typed; behind a share, in a share's sight (its keys, and completions
// from within it). A query it cannot read shows why, and where; one it reads
// differently from how it is written shows how. Terms are completed from
// the keys, their fixed values, and what the library holds (handles, tags,
// folders, hashtags, domains), in a dropdown under the text. `?` lists the
// terms. Enter (the keyboard's search key on a phone) runs the query.
import {
  computed,
  onUnmounted,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { call, client } from '../api'
import { useAnchoredPopover } from '../composables/useAnchoredPopover'
import { composing } from '../composing'
import { useLinkSearch } from '../link-search'
import { PLATFORM_NAMES } from '../platforms'
import {
  completing,
  KEYS,
  quoteValue,
  readQuery,
  SHARE_KEYS,
  type Completing,
} from '../query'
import { shareSlug, slugParam } from '../share'
import { orderNames, SORT_NAMES } from '../sort-term'
import { can } from '../user'
import QueryHelp from './QueryHelp.vue'
import QueryTerm from './QueryTerm.vue'
const props = withDefaults(
  defineProps<{
    placeholder?: string
    label?: string
    /** Behind a share: the profile whose attached posts the list shows. */
    relatedTo?: string
    /**
     * A key's values for the query around the term completed, in place
     * of the fixed ones (`KEY_VALUES`): the orders the list can take.
     */
    values?: (key: string, rest: string) => string[] | undefined
  }>(),
  {
    placeholder: '搜索收藏',
    label: '搜索或筛选',
    relatedTo: '',
  },
)
/** The keys it completes: behind a share, only those a share takes. */
const keys = (): readonly string[] => (shareSlug.value ? SHARE_KEYS : KEYS)
/** What completes a value: from the library, or from within the share. */
const suggest = (
  kind: Extract<Completing['source'], { kind: 'remote' }>['remote'],
  prefix: string,
) =>
  shareSlug.value
    ? client.public[':slug'].query.suggest.$get({
        param: { slug: slugParam() },
        query: {
          kind,
          prefix,
          ...(props.relatedTo ? { related_to: props.relatedTo } : {}),
        },
      })
    : client.query.suggest.$get({ query: { kind, prefix } })
const text = defineModel<string>({ required: true })
const emit = defineEmits<{ submit: [query: string] }>()
// A link opens what it names, when saved (link-search.ts).
const links = useLinkSearch(text)
const AT = /^@/
/** Text a new term starts right after: nothing, a space or a ( . */
const OPEN_END = /[\s(]$/
const id = useId()
const input = useTemplateRef<HTMLInputElement>('input')
const bar = useTemplateRef<HTMLElement>('bar')
const list = useTemplateRef<HTMLElement>('list')
const helpButton = useTemplateRef<HTMLElement>('helpButton')
const read = computed(() => readQuery(text.value))
const error = computed(() => (text.value.trim() ? read.value.error : undefined))
/** How the query reads, when that is not how it is written. */
const parsed = computed(() =>
  !error.value && read.value.parsed && read.value.parsed !== text.value.trim()
    ? read.value.parsed
    : '',
)
/** The query around the error, the place itself marked. */
const marked = computed(() => {
  const at = error.value?.position ?? 0
  return {
    before: text.value.slice(Math.max(0, at - 24), at),
    at: text.value.slice(at, at + 1) || ' ',
    after: text.value.slice(at + 1, at + 25),
  }
})

/** What each key selects, beside it in the dropdown. */
const KEY_TEXT: Record<string, string> = {
  from: '作者',
  mentions: '提到',
  quotes: '引用其动态',
  reposts: '转发其动态',
  'reposted-by': '转发者',
  protected: '私密账号',
  related: '相关的收藏',
  rel: '关注关系',
  is: '动态类型',
  has: '媒体或链接',
  domain: '链接域名',
  lang: '语言',
  platform: '平台',
  since: '发布日期起',
  until: '发布日期前',
  within: '最近发布',
  saved: '收藏时间',
  'saved-since': '收藏日期起',
  'saved-until': '收藏日期前',
  tag: '标签',
  note: '备注',
  folder: '收藏夹',
  state: '原站状态',
  type: '动态或账号',
  sensitive: '敏感内容',
  sort: '排序',
}
/** An order's two directions, `sort:`'s values (relevance has none). */
const SORT_TEXT = Object.fromEntries(
  Object.entries(SORT_NAMES).flatMap(([sort, name]) => {
    if (sort === 'relevance') return [[sort, name]]
    const { desc, asc } = orderNames(sort)
    return [
      [sort, `${name} · ${desc}`],
      [`${sort}-asc`, `${name} · ${asc}`],
    ]
  }),
)
/** What each fixed value means. */
const VALUE_TEXT: Record<string, string> = {
  original: '原创',
  quote: '引用',
  repost: '转发',
  image: '图片',
  video: '视频',
  media: '图片或视频',
  link: '链接',
  post: '动态',
  profile: '账号',
  deleted: '原站已删除',
  suspended: '被封禁',
  author_deleted: '作者账号已不存在',
  yes: '是',
  no: '否',
  ...PLATFORM_NAMES,
  ja: '日语',
  zh: '中文',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁体中文',
  ko: '韩语',
  en: '英语',
  es: '西班牙语',
  fr: '法语',
  de: '德语',
  pt: '葡萄牙语',
  'following:': '关注的',
  'followers:': '粉丝',
  'mutual:': '互关',
  'following-only:': '单向关注',
  'followers-only:': '单向粉丝',
  ...SORT_TEXT,
}

interface Option {
  /** What replaces the term at the caret. */
  insert: string
  /** The term as it will read, coloured by its grammar. */
  term: string
  detail?: string
}
interface Suggestion {
  value: string
  label?: string
  count?: number
}
const options = shallowRef<Option[]>([])
const active = shallowRef(-1)
let target: Completing | undefined
/** What the library offered, by kind and prefix. */
const cache = new Map<string, Suggestion[]>()
let asked = 0
let timer: ReturnType<typeof setTimeout> | undefined
onUnmounted(() => clearTimeout(timer))

/** What completes the term at the caret, at once or after a short pause. */
/** The caret moved by a key: the term under it may be another. */
function caretMoved(event: KeyboardEvent) {
  if (!composing(event)) complete()
}
function complete() {
  const el = input.value
  if (!el || document.activeElement !== el) return close()
  // The field itself: the model follows it a render later.
  const caret = el.selectionStart ?? el.value.length
  target = completing(el.value, caret, keys(), props.values)
  clearTimeout(timer)
  const c = target
  if (!c) return close()
  const done = (insert: string): Option => ({
    insert: `${c.lead}${insert}`,
    term: `${c.lead}${insert}`.trimEnd(),
  })
  if (c.source.kind === 'keys') {
    const prefix = c.prefix.toLowerCase()
    return show(
      keys()
        .filter(
          // Notes are the admin's: for anyone else `note:` is a plain word.
          (k) => k.startsWith(prefix) && (k !== 'note' || can.organize),
        )
        .map((k) => ({
          ...done(`${k}:`),
          detail: KEY_TEXT[k],
        })),
    )
  }
  if (c.source.kind === 'values') {
    const prefix = c.prefix.toLowerCase()
    return show(
      c.source.values
        .filter((v) => v.startsWith(prefix) && v !== prefix)
        .map((v) => ({
          ...done(v.endsWith(':') ? v : `${v} `),
          detail: VALUE_TEXT[v],
        })),
      // A value already whole (`sort:published`, `lang:zh`) is meant:
      // Enter runs it rather than taking a longer one (`published-asc`).
      !c.source.values.includes(prefix),
    )
  }
  const { remote } = c.source
  // A handle is completed without its `@`; the rest as typed.
  const prefix = remote === 'handle' ? c.prefix.replace(AT, '') : c.prefix
  const key = `${remote}\n${prefix}`
  const quoted = c.lead.endsWith('"')
  const toOption = (item: Suggestion): Option => {
    const value = quoted
      ? `${item.value.replaceAll('"', '""')}" `
      : `${remote === 'handle' || remote === 'hashtag' ? item.value : quoteValue(item.value)} `
    const counted = item.count === undefined ? '' : `${item.count} 条`
    return {
      ...done(value),
      detail:
        remote === 'handle'
          ? [item.label, counted].filter(Boolean).join(' · ')
          : counted,
    }
  }
  const known = cache.get(key)
  if (known) return show(known.map(toOption))
  // Until they come, offer nothing: the last values were for another prefix.
  close()
  const version = ++asked
  timer = setTimeout(async () => {
    try {
      const { items } = await call(suggest(remote, prefix))
      cache.set(key, items)
      if (version === asked && target === c) show(items.map(toOption))
    } catch {
      // Nothing to offer; the query still reads.
    }
  }, 120)
}
function typed(event: Event) {
  complete()
  links.input(event)
}
/** Offer these, the first ready for Enter unless `ready` says not. */
function show(found: Option[], ready = true) {
  options.value = found
  active.value = found.length && ready ? 0 : -1
}
function close() {
  options.value = []
  active.value = -1
}
/** Put text in the field at once, caret and all; the model follows. */
function put(value: string, caret: number) {
  const el = input.value
  if (!el) return
  el.value = value
  if (document.activeElement !== el) el.focus()
  el.setSelectionRange(caret, caret)
  text.value = value
}
function accept(option: Option) {
  const c = target
  const el = input.value
  if (!c || !el) return
  put(
    el.value.slice(0, c.start) + option.insert + el.value.slice(c.end),
    c.start + option.insert.length,
  )
  close()
  // The next term may be completed in turn.
  complete()
}
function keydown(event: KeyboardEvent) {
  // The input method's: its candidates, the Enter that commits them, the
  // Esc that cancels them, never the list's or the search's.
  if (composing(event)) return
  const open = options.value.length > 0
  if (event.key === 'ArrowDown' && open) {
    event.preventDefault()
    active.value = (active.value + 1) % options.value.length
  } else if (event.key === 'ArrowUp' && open) {
    event.preventDefault()
    active.value =
      (active.value - 1 + options.value.length) % options.value.length
  } else if (
    (event.key === 'Enter' || event.key === 'Tab') &&
    options.value[active.value]
  ) {
    // None chosen: Enter runs the query, Tab leaves the field.
    event.preventDefault()
    accept(options.value[active.value]!)
  } else if (event.key === 'Escape') {
    // Closes the list; never empties the field, as a search field's Esc
    // would (its ✕ does that).
    event.preventDefault()
    close()
  } else if (event.key === 'Enter') {
    // Inside the filters' own form, Enter is this box's alone.
    event.preventDefault()
    submit()
  }
}
function submit() {
  close()
  const problem = error.value
  if (problem) {
    // To the place it cannot read.
    input.value?.focus()
    input.value?.setSelectionRange(problem.position, problem.position + 1)
    return
  }
  links.submit((input.value?.value ?? text.value).trim(), (query) =>
    emit('submit', query),
  )
}
/**
 * Focus gone elsewhere in the page closes the list; the window losing it
 * (another app, another tab) leaves it for when it comes back.
 */
function blurred() {
  if (document.hasFocus()) close()
}
function clear() {
  close()
  put('', 0)
}

// The dropdown lines up with the text, under the whole box.
const { place } = useAnchoredPopover({
  element: () => list.value,
  anchor: () => {
    const box = bar.value?.getBoundingClientRect()
    const field = input.value?.getBoundingClientRect()
    if (!box || !field) return undefined
    const width = list.value?.offsetWidth ?? 0
    return {
      top: box.top,
      bottom: box.bottom,
      left: field.left,
      right: field.left + width,
    }
  },
  shown: () => options.value.length > 0,
})
watch(options, place, { flush: 'post' })
// The chosen option stays in sight.
watch(
  active,
  (i) => {
    if (i >= 0) list.value?.children[i]?.scrollIntoView?.({ block: 'nearest' })
  },
  { flush: 'post' },
)

const help = shallowRef(false)
/** Whether the whole box shows, under no sticky bar. */
function inView(el: HTMLElement) {
  const box = el.getBoundingClientRect()
  if (box.top < 0 || box.bottom > window.innerHeight) return false
  return [
    [box.left + 4, box.top + 2],
    [box.right - 4, box.bottom - 2],
  ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)))
}
/**
 * The help opened from elsewhere (the filter card's query syntax link): it hangs from
 * this box, so a box scrolled away, or under a sticky bar, comes into the
 * middle of the window first (the help follows it there) and takes the
 * focus.
 */
function openHelp() {
  const el = bar.value
  if (!el) return
  if (!inView(el)) {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' })
  }
  input.value?.focus({ preventScroll: true })
  help.value = true
}
defineExpose({ openHelp })
/** An entry of `?`: in at the caret, spaced from what is before it. */
function insert(snippet: string, caret: number) {
  help.value = false
  const el = input.value
  if (!el) return
  const at = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? at
  const before = el.value.slice(0, at)
  const space =
    snippet.startsWith(' ') || !before || OPEN_END.test(before) ? '' : ' '
  put(
    `${before}${space}${snippet}${el.value.slice(end)}`,
    at + space.length + caret,
  )
  complete()
}
// A box's button, as the box's other ✕ and ?; lit while pressed, hovered
// or (the ?) open.
const BUTTON =
  'size-8 grid flex-none place-items-center rounded-full text-subtle active:(bg-text/8 text-text) hover:(bg-text/8 text-text) aria-expanded:(bg-text/8 text-text) focus-visible:outline-offset--2'
</script>

<template>
  <div class="query relative" role="search">
    <!-- One box: the ring of focus is the whole of it, not the field inside.
           Inside the box (offset -2px), so no scroller it sits in (the
           sidebar's, a sticky header) can cut it: whole and even on every
           side, with its corners. -->
    <div
      ref="bar"
      class="bar pl-3 pr-1 rounded bg-fill flex gap-1 min-h-10 items-center focus-within:outline-offset--2 focus-within:[outline:2px_solid_var(--link)]"
    >
      <span
        class="i-lucide-search text-subtle mr-1 size-4.5"
        aria-hidden="true"
      />
      <input
        ref="input"
        v-model="text"
        type="search"
        class="field border-0 bg-transparent flex-1 min-h-10 min-w-0 text-16 placeholder:text-subtle focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden aria-[invalid=true]:([text-decoration:underline_wavy_var(--destructive)] [text-underline-offset:4px])"
        :placeholder="placeholder"
        :aria-label="label"
        role="combobox"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="search"
        aria-autocomplete="list"
        :aria-expanded="options.length > 0"
        :aria-controls="`${id}-options`"
        :aria-activedescendant="
          active >= 0 ? `${id}-option-${active}` : undefined
        "
        :aria-invalid="!!error"
        :aria-describedby="error || parsed ? `${id}-note` : undefined"
        @input="typed"
        @click="complete"
        @keyup.left="caretMoved"
        @keyup.right="caretMoved"
        @keydown="keydown"
        @blur="blurred"
      />
      <button
        v-if="text"
        type="button"
        :class="BUTTON"
        aria-label="清空搜索框"
        title="清空搜索框"
        @click="clear"
      >
        <span class="i-lucide-x size-4.5" aria-hidden="true" />
      </button>
      <button
        ref="helpButton"
        type="button"
        :class="BUTTON"
        aria-label="查询语法"
        title="查询语法"
        :aria-expanded="help"
        @click="help = !help"
      >
        <span class="i-lucide-circle-question-mark size-5" aria-hidden="true" />
      </button>
    </div>
    <ul
      v-show="options.length"
      :id="`${id}-options`"
      ref="list"
      class="query-card list-none max-h-[min(50dvh,20rem)] max-w-[min(22.5rem,calc(100vw-1rem))] min-w-55"
      popover="manual"
      role="listbox"
      aria-label="补全"
    >
      <li
        v-for="(option, i) in options"
        :id="`${id}-option-${i}`"
        :key="option.insert"
        role="option"
        :aria-selected="i === active"
        class="px-3.5 py-1.75 flex gap-4 cursor-pointer whitespace-nowrap items-baseline"
        :class="i === active && 'bg-link/12'"
        @pointerdown.prevent="accept(option)"
        @pointermove="active = i"
      >
        <QueryTerm
          class="option-term flex-none !text-14"
          :text="option.term"
        /><span
          v-if="option.detail"
          class="option-detail text-subtle text-right flex-1 min-w-0 truncate text-13"
          >{{ option.detail }}</span
        >
      </li>
    </ul>
    <p
      v-if="error"
      :id="`${id}-note`"
      class="text-destructive mx-0.5 mb-0 mt-1 [overflow-wrap:anywhere] text-13"
      role="alert"
    >
      {{ error.message }}
      <code
        class="text-text mt-0.5 block whitespace-pre text-ellipsis [font-family:var(--mono,ui-monospace,'SF_Mono',Menlo,monospace)] overflow-hidden"
        >{{ marked.before
        }}<mark class="text-card rounded-0.5 bg-destructive">{{
          marked.at
        }}</mark
        >{{ marked.after }}</code
      >
    </p>
    <p
      v-else-if="parsed"
      :id="`${id}-note`"
      class="text-subtle mx-0.5 mb-0 mt-1 [overflow-wrap:anywhere] text-13"
    >
      解析为 <QueryTerm :text="parsed" />
    </p>
    <QueryHelp
      v-if="help"
      :anchor="() => bar?.getBoundingClientRect()"
      :toggle="() => helpButton"
      @close="help = false"
      @insert="insert"
    />
  </div>
</template>
