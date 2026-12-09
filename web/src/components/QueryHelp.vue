<script setup vapor lang="ts">
// The terms of the query language by group, each an example and what it
// does; the full reference is `docs/agent.md` section 6. Choosing one puts
// its key (or operator) into the box at the caret.
import { onMounted, onUnmounted, useTemplateRef } from 'vue'
import { useAnchoredPopover } from '../composables/useAnchoredPopover'
import { composing } from '../composing'
import { PLATFORM_IDS } from '../platforms'
import { KEYS, SHARE_KEYS } from '../query'
import { shareSlug } from '../share'
import { can } from '../user'
import QueryTerm from './QueryTerm.vue'
import type { Box } from '../action-menu'

const props = defineProps<{
  /** The box it opens under, and its own button, which toggles it. */
  anchor: () => Box | undefined
  toggle: () => HTMLElement | null | undefined
}>()
const emit = defineEmits<{
  close: []
  /** Text for the box, and where in it the caret goes. */
  insert: [text: string, caret: number]
}>()

interface Row {
  example: string
  text: string
  /** Put into the box; the caret after it unless `caret` says. */
  insert: string
  caret?: number
  /** More than fits on the line: the values it takes. */
  more?: string
}
const ALL_GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: '组合',
    rows: [
      { example: '猫 狗', text: '两者都有', insert: ' ' },
      { example: '猫 OR 狗', text: '任一', insert: ' OR ' },
      { example: '-广告', text: '排除', insert: '-' },
      { example: '(猫 OR 狗) 图', text: '分组', insert: '()', caret: 1 },
      { example: '"两个 词"', text: '整个短语', insert: '""', caret: 1 },
    ],
  },
  {
    title: '人和关系',
    rows: [
      { example: 'from:@alice', text: '作者', insert: 'from:' },
      { example: 'mentions:@alice', text: '提到', insert: 'mentions:' },
      { example: 'reposted-by:@alice', text: '转发者', insert: 'reposted-by:' },
      { example: 'quotes:@alice', text: '引用其动态', insert: 'quotes:' },
      { example: 'reposts:@alice', text: '转发其动态', insert: 'reposts:' },
      {
        example: 'rel:following:@alice',
        text: '关注关系',
        insert: 'rel:',
        more: 'following 关注的、followers 粉丝、mutual 互关、following-only 单向关注、followers-only 单向粉丝',
      },
    ],
  },
  {
    title: '内容',
    rows: [
      { example: '#猫', text: '话题', insert: '#' },
      { example: 'domain:youtube.com', text: '链接域名', insert: 'domain:' },
      {
        example: 'lang:ja',
        text: '语言',
        insert: 'lang:',
        more: 'ja、zh、ko、en、es、fr、de、pt…',
      },
      {
        example: 'has:image',
        text: '媒体、链接、文章或投票',
        insert: 'has:',
        more: 'image、video、media、link、article、poll',
      },
      {
        example: 'is:quote',
        text: '动态类型',
        insert: 'is:',
        more: 'original、quote、repost',
      },
    ],
  },
  {
    title: '时间',
    rows: [
      { example: 'since:2026-01-01', text: '发布日期起', insert: 'since:' },
      { example: 'until:2026-02-01', text: '发布日期前', insert: 'until:' },
      {
        example: 'within:30d',
        text: '最近发布',
        insert: 'within:',
        more: '30d、12h',
      },
      {
        example: 'saved:7d',
        text: '收藏时间',
        insert: 'saved:',
        more: '7d、12h、2026-11-01；saved-since:、saved-until:',
      },
    ],
  },
  {
    title: '整理和状态',
    rows: [
      // One's own tags and notes: a share's visitor has none to name.
      ...(can.organize
        ? [
            { example: 'tag:研究', text: '标签', insert: 'tag:' },
            {
              example: 'note:待看',
              text: '备注',
              insert: 'note:',
              more: '不能用在收藏夹中；搜索的词本来也会找备注',
            },
          ]
        : []),
      { example: 'folder:猫', text: '收藏夹', insert: 'folder:' },
      // What one brought into the pool; nobody else can be named (Q131).
      ...(can.organize
        ? [
            {
              example: 'by:me',
              text: '我采集的',
              insert: 'by:me',
              more: '-by:me 为不是我采集的',
            },
          ]
        : []),
      {
        example: 'state:deleted',
        text: '原站状态',
        insert: 'state:',
        more: 'deleted、suspended、author_deleted',
      },
      {
        example: 'type:profile',
        text: '动态或账号',
        insert: 'type:',
        more: 'post、profile',
      },
      { example: 'sensitive:yes', text: '敏感内容', insert: 'sensitive:' },
      { example: 'protected:yes', text: '私密账号', insert: 'protected:' },
      {
        example: 'platform:x',
        text: '平台',
        insert: 'platform:',
        more: PLATFORM_IDS.join('、'),
      },
    ],
  },
  {
    title: '排序',
    rows: [
      {
        example: 'sort:published-asc',
        text: '排序',
        insert: 'sort:',
        // A share's list has no save times or sizes to order by.
        more: shareSlug.value
          ? 'relevance、published、updated、followers、following；加-asc为反向'
          : 'relevance、published、saved、updated、storage、followers、following；加-asc为反向',
      },
    ],
  },
]

/** The key a row puts in, if it is one (`from:`). */
const keyOf = (row: Row) =>
  (KEYS as readonly string[]).find((key) => row.insert === `${key}:`)
// Behind a share, only the keys a share takes.
const GROUPS = shareSlug.value
  ? ALL_GROUPS.map((group) => ({
      ...group,
      rows: group.rows.filter((row) => {
        const key = keyOf(row)
        return !key || SHARE_KEYS.includes(key as (typeof SHARE_KEYS)[number])
      }),
    })).filter((group) => group.rows.length)
  : ALL_GROUPS

const panel = useTemplateRef<HTMLElement>('panel')
useAnchoredPopover({
  element: () => panel.value,
  anchor: props.anchor,
  shown: () => true,
  // Its own button toggles it; a press anywhere else closes it.
  outside: (event) => {
    if (!props.toggle()?.contains(event.target as Node)) emit('close')
  },
})
function escape(event: KeyboardEvent) {
  // The box's input method cancelling its text keeps the help open.
  if (event.key !== 'Escape' || composing(event)) return
  event.preventDefault()
  emit('close')
}
onMounted(() => document.addEventListener('keydown', escape))
onUnmounted(() => document.removeEventListener('keydown', escape))
// A row shaded by the pointer, a touch or the keyboard alike.
const ROW =
  'w-full flex items-baseline gap-3 whitespace-nowrap px-3.5 py-1.5 text-left pressable focus-visible:(bg-fill outline-none)'
function choose(row: Row) {
  emit('insert', row.insert, row.caret ?? row.insert.length)
}
</script>

<template>
  <div
    ref="panel"
    class="query-card max-h-[min(70dvh,32.5rem)] w-[min(23.75rem,calc(100vw-1rem))]"
    popover="manual"
    role="dialog"
    aria-label="查询语法"
  >
    <section
      v-for="group in GROUPS"
      :key="group.title"
      class="[&+&]:(mt-1 pt-1 border-t border-separator)"
    >
      <h3 class="text-subtle font-semibold mx-3.5 mb-0.5 mt-1.5 text-12">
        {{ group.title }}
      </h3>
      <button
        v-for="row in group.rows"
        :key="row.example"
        type="button"
        :class="ROW"
        :title="row.more ? `${row.text}：${row.more}` : row.text"
        @click="choose(row)"
      >
        <QueryTerm class="flex-none !text-14" :text="row.example" /><span
          class="meaning text-subtle text-right flex-1 min-w-0 truncate text-13"
          >{{ row.text }}</span
        >
      </button>
    </section>
  </div>
</template>
