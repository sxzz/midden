<script setup vapor lang="ts">
import { computed, ref } from 'vue'
import {
  DEFAULT_COUNT,
  DEFAULT_MAX_FILE_MB,
  fileLimits,
  optionsSummary,
  ranges,
  scopeOf,
  scopes,
  withScope,
  type Options,
  type Scope,
} from '../capture-options'
import ChevronIcon from './ui/ChevronIcon.vue'
/**
 * The options of a capture or an update, the same wherever one starts. Only
 * what applies to the target shows, and a choice's own options only while
 * it is on.
 */
const {
  profiles = true,
  posts = true,
  relations = true,
  relationsHint = '',
  collapsible = false,
  disabled = false,
} = defineProps<{
  /** The target holds profiles: their timeline and lists. */
  profiles?: boolean
  /** The target holds single posts. */
  posts?: boolean
  /** A profile's lists can be fetched (fetch relations). */
  relations?: boolean
  relationsHint?: string
  /** Folded under a summary line, as on the link form. */
  collapsible?: boolean
  disabled?: boolean
}>()
// Repeated by every row; `sub` rows (a choice's own options) sit one step in.
// A row spans its card, so its shade under a pointer or a finger does too;
// its text and the hairline above it start at `--row-start`.
const ROW_BASE =
  'relative flex min-h-12 items-center justify-between gap-3 py-1.5 pl-[var(--row-start)] pr-inset text-15 pressable before:(content-empty absolute left-[var(--row-start)] right-0 top-0 h-px bg-separator)'
const ROW = `row ${ROW_BASE} [--row-start:var(--inset)]`
const SUB = `row ${ROW_BASE} [--row-start:calc(var(--inset)*2)]`
const SWITCH =
  'relative h-7 w-11.5 flex-none cursor-pointer appearance-none rounded-3.5 bg-fill m-0 [transition:background_160ms_ease] checked:bg-link disabled:(cursor-default opacity-50) after:(content-empty absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] [transition:transform_160ms_ease]) checked:after:translate-x-4.5 motion-reduce:(transition-none after:transition-none)'
const FIELD = 'min-h-8 rounded-lg border-0 bg-fill text-15 text-inherit'
const model = defineModel<Options>({ required: true })
const open = ref(false)
/** The scope and number fetch posts turns back on. */
let last: Pick<Options, 'posts' | 'count'> = { posts: 'latest' }

const timeline = computed(() => profiles && model.value.posts !== 'none')
const scope = computed(() => scopeOf(model.value))
const summary = computed(() => optionsSummary(model.value, { profiles, posts }))
const fileLimit = computed(() => model.value.max_file_mb ?? DEFAULT_MAX_FILE_MB)

function set(patch: Partial<Options>) {
  model.value = { ...model.value, ...patch }
}
function setPosts(on: boolean) {
  if (on) model.value = { ...model.value, ...last }
  else {
    const { count, ...rest } = model.value
    last = { posts: rest.posts, ...(count === undefined ? {} : { count }) }
    model.value = { ...rest, posts: 'none' }
  }
}
function setCount(event: Event) {
  const input = event.target as HTMLInputElement
  const value = Math.round(Number(input.value))
  const count =
    input.value && Number.isFinite(value)
      ? Math.min(Math.max(value, 1), 100_000)
      : DEFAULT_COUNT
  input.value = String(count)
  set({ count })
}
function setSince(value: string) {
  const { since_days: _, ...rest } = model.value
  model.value = value
    ? { ...rest, since_days: Number(value) as Options['since_days'] }
    : rest
}
const checked = (event: Event) => (event.target as HTMLInputElement).checked
const chosen = (event: Event) => (event.target as HTMLSelectElement).value
</script>

<template>
  <component
    :is="collapsible ? 'details' : 'div'"
    class="capture-options shadow-[inset_0_1px_0_var(--separator)]"
    @toggle="
      (event: Event) => (open = (event.target as HTMLDetailsElement).open)
    "
  >
    <summary
      v-if="collapsible"
      class="pl-inset pr-[calc(var(--inset)-0.25rem)] list-none pressable flex gap-2 min-h-12 cursor-pointer select-none items-center focus-visible:outline-offset--2 [&::-webkit-details-marker]:hidden"
    >
      <span class="title flex-none text-16">采集选项</span>
      <span
        class="summary text-subtle text-right flex-1 min-w-0 truncate text-15"
        >{{ summary }}</span
      >
      <ChevronIcon :open="open" />
    </summary>
    <fieldset
      class="m-0 p-0 border-0 min-w-0"
      :class="collapsible ? '' : '[&>.row:first-child]:before:hidden'"
      :disabled="disabled"
    >
      <template v-if="profiles">
        <label :class="ROW"
          ><span>抓动态</span
          ><input
            :class="SWITCH"
            type="checkbox"
            role="switch"
            :checked="model.posts !== 'none'"
            @change="setPosts(checked($event))"
        /></label>
        <template v-if="timeline">
          <label :class="SUB"
            ><span>抓取范围</span
            ><span class="flex-none relative"
              ><select
                :class="`${FIELD} appearance-none py-1 pl-2.5 pr-7.5`"
                aria-label="抓取范围"
                :value="scope"
                @change="model = withScope(model, chosen($event) as Scope)"
              >
                <option v-for="s in scopes" :key="s.value" :value="s.value">
                  {{ s.label }}
                </option></select
              ><ChevronIcon
                class="pointer-events-none right-1 top-[calc(50%-0.75rem)] absolute" /></span
          ></label>
          <label v-if="scope === 'latest' || scope === 'max'" :class="SUB"
            ><span>条数</span
            ><input
              :class="`${FIELD} w-24 px-2.5 py-1 text-right`"
              type="number"
              inputmode="numeric"
              min="1"
              max="100000"
              step="1"
              aria-label="条数"
              :value="model.count ?? DEFAULT_COUNT"
              @change="setCount"
          /></label>
          <label :class="SUB"
            ><span>发布日期</span
            ><span class="flex-none relative"
              ><select
                :class="`${FIELD} appearance-none py-1 pl-2.5 pr-7.5`"
                aria-label="发布日期"
                :value="String(model.since_days ?? '')"
                @change="setSince(chosen($event))"
              >
                <option value="">全部</option>
                <option
                  v-for="r in ranges"
                  :key="r.value"
                  :value="String(r.value)"
                >
                  {{ r.label }}
                </option></select
              ><ChevronIcon
                class="pointer-events-none right-1 top-[calc(50%-0.75rem)] absolute" /></span
          ></label>
          <label :class="SUB"
            ><span>仅采集含图片或视频的动态</span
            ><input
              :class="SWITCH"
              type="checkbox"
              role="switch"
              :checked="model.media_only"
              @change="set({ media_only: checked($event) })"
          /></label>
          <label :class="SUB"
            ><span>包含引用和转发</span
            ><input
              :class="SWITCH"
              type="checkbox"
              role="switch"
              :checked="model.include_shared"
              @change="set({ include_shared: checked($event) })"
          /></label>
        </template>
      </template>
      <label v-if="timeline || posts" :class="ROW"
        ><span>采集引用、转发的原帖</span
        ><input
          :class="SWITCH"
          type="checkbox"
          role="switch"
          :checked="model.capture_references"
          @change="set({ capture_references: checked($event) })"
      /></label>
      <label v-if="profiles && relations" :class="ROW"
        ><span
          >抓关系网<small
            v-if="relationsHint"
            class="hint text-subtle block text-13"
            >{{ relationsHint }}</small
          ></span
        ><input
          :class="SWITCH"
          type="checkbox"
          role="switch"
          :checked="model.relations"
          @change="set({ relations: checked($event) })"
      /></label>
      <label :class="ROW"
        ><span
          >文件大小上限<small class="hint text-subtle block text-13"
            >更大的文件只保存缩略图，可手动下载</small
          ></span
        ><span class="flex-none relative"
          ><select
            :class="`${FIELD} appearance-none py-1 pl-2.5 pr-7.5`"
            aria-label="文件大小上限"
            :value="String(fileLimit)"
            @change="set({ max_file_mb: Number(chosen($event)) })"
          >
            <option
              v-for="limit in fileLimits(fileLimit)"
              :key="limit.value"
              :value="String(limit.value)"
            >
              {{ limit.label }}
            </option></select
          ><ChevronIcon
            class="pointer-events-none right-1 top-[calc(50%-0.75rem)] absolute" /></span
      ></label>
    </fieldset>
  </component>
</template>
