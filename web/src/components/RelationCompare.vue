<script setup vapor lang="ts">
import { computed, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorText, type RelationCompare } from '../api'
import {
  accountViews,
  compareModel,
  followCells,
  followMatrix,
  followSentences,
  itemViews,
  parseSubset,
  SIDES,
  subsetKey,
  type CompareSide,
} from '../compare'
import { useGraphCanvas } from '../composables/useGraphCanvas'
import { useRetry } from '../composables/useRetry'
import { useViewer } from '../composables/useViewer'
import { GRAPH_PAGE } from '../graph'
import { readCompare } from '../reads'
import {
  briefFetchNote,
  defaultRelMin,
  perspectiveName,
  relationQuery,
  relMinOf,
} from '../relation-filter'
import { formatCount } from '../trends'
import CompareCombos from './CompareCombos.vue'
import GraphNodeCard from './GraphNodeCard.vue'
import MiniAvatar from './MiniAvatar.vue'
import PerspectivePicker from './PerspectivePicker.vue'
import AppLink from './ui/AppLink.vue'
import LoadError from './ui/LoadError.vue'
import RefreshButton from './ui/RefreshButton.vue'
import SkeletonBox from './ui/SkeletonBox.vue'
import Spinner from './ui/Spinner.vue'
import ViewerBar from './ViewerBar.vue'
import ViewerMark from './ViewerMark.vue'
// Relation compare: several accounts side by side. Who follows whom among them, then
// for one side (whom they follow, or who follows them) the accounts at least
// k of them share, by exact subset, as a grid or a graph. Everything is in
// the address: the accounts (`rel_of`, in order), `rel`, `rel_min`, the
// subset shown alone (`only`), the view and the viewer.
const props = defineProps<{ showSensitive?: boolean }>()
const route = useRoute()
const router = useRouter()
/** The address while this page is the one shown (it stays cached). */
let last = route.query
const query = computed(() =>
  route.name === 'compare' ? (last = route.query) : last,
)
const values = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === 'string' && !!item,
  )
const keys = computed(() => [...new Set(values(query.value.rel_of))])
const side = computed<CompareSide>(() =>
  query.value.rel === 'followers' ? 'followers' : 'following',
)
const min = computed(() =>
  relMinOf(values(query.value.rel_min)[0] ?? null, keys.value.length),
)
const only = computed(() =>
  parseSubset(values(query.value.only)[0], keys.value.length),
)
/** The view asked for; without WebGL 2 it is the grid. */
const view = computed<'grid' | 'graph'>(() =>
  query.value.view === 'graph' ? 'graph' : 'grid',
)
const { viewer, ready, setViewer } = useViewer()
const dim = shallowRef(false)

function go(change: Record<string, string | string[] | undefined>) {
  const next: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries({ ...query.value, ...change }))
    if (value !== undefined && value !== null)
      next[key] = value as string | string[]
  void router.replace({ name: 'compare', query: next })
}
function setKeys(next: string[]) {
  const n = next.length
  // A subset or threshold of other accounts means nothing now.
  go({
    rel_of: next,
    only: undefined,
    rel_min:
      min.value > n || min.value === defaultRelMin(n)
        ? undefined
        : String(min.value),
  })
}
const adding = computed({
  get: () => [] as string[],
  set: (value: string[]) => setKeys([...keys.value, ...value]),
})
function remove(i: number) {
  setKeys(keys.value.filter((_key, j) => j !== i))
}
function step(by: number) {
  const n = keys.value.length
  const value = Math.min(n, Math.max(1, min.value + by))
  go({
    rel_min: value === defaultRelMin(n) ? undefined : String(value),
    only: undefined,
  })
}
function pick(of: number[] | undefined) {
  go({ only: of ? subsetKey(of) : undefined })
}

const data = shallowRef<RelationCompare>()
const error = shallowRef('')
const loading = shallowRef(false)
const limit = shallowRef(GRAPH_PAGE)
const selected = shallowRef<string>()
let controller = new AbortController()
async function load() {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  if (!keys.value.length) {
    data.value = undefined
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await readCompare(
      {
        rel_of: keys.value,
        rel: side.value,
        rel_min: min.value,
        ...(only.value ? { only: only.value } : {}),
        limit: limit.value,
        ...(viewer.value ? { viewer: viewer.value } : {}),
      },
      signal,
    )
    if (signal.aborted) return
    data.value = result
    error.value = ''
  } catch (e) {
    if (!signal.aborted) error.value = errorText(e)
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
watch(
  () =>
    ready.value
      ? [
          keys.value.join('\n'),
          side.value,
          min.value,
          only.value?.join(','),
          viewer.value,
        ].join('|')
      : '',
  (state, before) => {
    if (!state) return
    // A new question starts from the first accounts again.
    if (state !== before) limit.value = GRAPH_PAGE
    selected.value = undefined
    void load()
  },
  { immediate: true },
)
function more() {
  limit.value += GRAPH_PAGE
  void load()
}
onUnmounted(() => controller.abort())

const accounts = computed(() => accountViews(data.value, props.showSensitive))
const items = computed(() =>
  itemViews(data.value, side.value, props.showSensitive),
)
const model = computed(() =>
  compareModel(data.value, side.value, props.showSensitive),
)
const matrix = computed(() => (data.value ? followMatrix(data.value) : []))
/** The compared accounts as the matrix and its sentences name them. */
const names = computed(() =>
  (data.value?.accounts ?? []).map((account) =>
    perspectiveName(account.key, account),
  ),
)
const cells = computed(() => followCells(matrix.value, names.value))
const sentences = computed(() => followSentences(matrix.value, names.value))
/** Up to four, the sentences read at once; beyond, they stay for phones. */
const SENTENCES_ALWAYS = 4
const notes = computed(() =>
  (data.value?.accounts ?? []).map((account) =>
    briefFetchNote(
      perspectiveName(account.key, account),
      account.lists,
      side.value,
    ),
  ),
)
const marked = computed(
  () => model.value.nodes.filter((view) => view.viewer).length,
)
const viewerName = computed(() =>
  data.value?.viewer
    ? perspectiveName(data.value.viewer.key, data.value.viewer)
    : '',
)
const selectedView = computed(() =>
  model.value.nodes.find((view) => view.key === selected.value),
)
const selectedOf = computed(
  () => items.value.find((item) => item.key === selected.value)?.of,
)
const labels = (of: number[]) =>
  of.map((i) => accounts.value[i]?.label ?? '').join('、')
/** Why a tapped account is here, by the compared accounts' names. */
const why = computed(() => {
  const of = selectedOf.value
  if (!of) return ''
  return side.value === 'following'
    ? `${labels(of)} 关注了TA`
    : `TA关注了 ${labels(of)}`
})
const onlyText = computed(() => (only.value ? `仅 ${labels(only.value)}` : ''))
const BADGES = 4

const {
  height,
  error: canvasError,
  canvas,
  choose,
} = useGraphCanvas({
  stage: useTemplateRef<HTMLElement>('stage'),
  surface: useTemplateRef<HTMLElement>('surface'),
  controls: useTemplateRef<HTMLElement>('controls'),
  model,
  selected,
  mode: view,
  minHeight: () => window.innerHeight * 0.8,
  dim: computed(() => dim.value && marked.value > 0),
})
const mode = computed(() =>
  view.value === 'graph' && !canvasError.value ? 'graph' : 'grid',
)

/** View in library: the library under the same relation filter. */
const libraryRoute = computed(() => ({
  name: 'collections',
  query: relationQuery(keys.value, side.value, min.value),
}))
// Not read: read again when it may work now.
useRetry(() => !!error.value && !loading.value, load)

const FRAME = 'bg-card shadow-[0_0_0_1px_var(--card-edge)]'
const SEGMENT = 'min-h-7.5 rounded-3.75 px-3.5 text-14 disabled:opacity-40'
const SEGMENT_ON =
  'bg-card text-text font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
const STEP =
  'size-8 grid place-items-center rounded-full bg-card text-18 text-text leading-none shadow-[inset_0_0_0_1px_var(--separator)] disabled:opacity-35'
const ZOOM =
  'size-9 grid place-items-center text-text pressable [&+button]:shadow-[inset_0_1px_0_var(--separator)]'
// The matrix: every cell is 30px square, filled by what it says.
const CELL = 'h-7.5 w-7.5 p-0 text-center'
const CELL_KIND = {
  self: 'bg-fill',
  none: '',
  follows: 'text-link font-bold',
  mutual: 'bg-link text-card font-bold',
}
// A name for the screen reader alone, drawn as the avatar's label.
const SR =
  'absolute size-px overflow-hidden whitespace-nowrap [clip-path:inset(50%)]'
</script>

<template>
  <div class="px-gutter">
    <section class="accounts mb-3" aria-label="对比的账号">
      <ul class="m-0 px-0 py-1 list-none flex gap-1 overflow-x-auto">
        <li
          v-for="(account, i) in accounts"
          :key="account.node.key"
          class="flex-none relative"
        >
          <button
            type="button"
            class="center px-0.5 py-1.5 rounded-xl pressable flex flex-col gap-1 w-19 items-center"
            :class="{ 'bg-fill': account.key === selected }"
            @click="choose(account.key, $event)"
            @auxclick="choose(account.key, $event)"
          >
            <span
              class="inline-grid relative [&_.viewer-mark]:(right--0.75 top--0.75 absolute)"
              ><MiniAvatar :view="account" :size="48" /><ViewerMark
                v-if="account.viewer"
                :relation="account.viewer"
            /></span>
            <span
              class="name max-w-full truncate text-12"
              :lang="account.lang"
              >{{ account.label }}</span
            >
          </button>
          <button
            v-if="accounts.length > 1"
            type="button"
            class="text-subtle rounded-full bg-card grid size-5.5 shadow-[0_1px_3px_rgba(0,0,0,0.2)] right-1 top-0 place-items-center absolute"
            :aria-label="`移除 ${account.label}`"
            @click="remove(i)"
          >
            <span class="i-lucide-x size-3.5" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <div class="add mt-2 rounded overflow-hidden" :class="FRAME">
        <PerspectivePicker
          v-model="adding"
          label="添加账号"
          empty=""
          :exclude="keys"
        />
      </div>
      <div
        v-if="accounts.length > 1"
        class="mt-2 px-inset py-2 rounded overflow-x-auto"
        :class="FRAME"
      >
        <table class="matrix border-collapse text-13">
          <thead>
            <tr>
              <td
                class="corner text-subtle pb-1 pl-0 pr-2 pt-0 text-left align-bottom h-7.5 w-7.5 whitespace-nowrap text-12"
                colspan="2"
                rowspan="2"
              >
                关注者 <span aria-hidden="true">→</span> 被关注
              </td>
              <th
                class="axis text-subtle font-medium px-0 pb-0.5 pt-0 text-center h-auto w-7.5 text-12"
                scope="colgroup"
                :colspan="accounts.length"
              >
                被关注
              </th>
            </tr>
            <tr>
              <th
                v-for="account in accounts"
                :key="account.key"
                :class="CELL"
                scope="col"
              >
                <MiniAvatar :view="account" :size="22" />
                <span :class="SR" :lang="account.lang">{{
                  account.label
                }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, a) in cells" :key="a">
              <th
                v-if="a === 0"
                class="axis text-subtle tracking-[0.125rem] font-medium py-0 pl-0 pr-1 text-center h-7.5 w-4.5 [writing-mode:vertical-rl] text-12"
                scope="rowgroup"
                :rowspan="cells.length"
              >
                关注者
              </th>
              <th :class="CELL" scope="row">
                <MiniAvatar :view="accounts[a]!" :size="22" />
                <span :class="SR" :lang="accounts[a]!.lang">{{
                  accounts[a]!.label
                }}</span>
              </th>
              <td
                v-for="(cell, b) in row"
                :key="b"
                class="shadow-[inset_0_0_0_0.5px_var(--separator)]"
                :class="[CELL, CELL_KIND[cell.kind]]"
                :title="cell.text || undefined"
                :aria-label="cell.text || undefined"
              >
                {{
                  cell.kind === 'mutual'
                    ? '⇄'
                    : cell.kind === 'follows'
                      ? '→'
                      : ''
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul
        v-if="sentences.length"
        class="sentences leading-[1.7] mx-0 mb-0 mt-2 px-inset py-2 list-none rounded text-14"
        :class="[FRAME, accounts.length > SENTENCES_ALWAYS && 'sm:hidden']"
        aria-label="互相关注"
      >
        <li v-for="sentence in sentences" :key="sentence">{{ sentence }}</li>
      </ul>
      <ul
        v-if="notes.length"
        class="notes text-subtle leading-[1.6] mx-1 mb-0 mt-2 p-0 list-none text-12"
      >
        <li v-for="note in notes" :key="note">{{ note }}</li>
      </ul>
    </section>

    <div ref="controls" class="pb-2 flex flex-col gap-2">
      <div class="flex flex-wrap gap-2 items-center">
        <div
          class="p-0.5 rounded-4.25 bg-fill inline-flex gap-0.5"
          role="group"
          aria-label="对比方向"
        >
          <button
            v-for="option in SIDES"
            :key="option.value"
            type="button"
            :class="[
              SEGMENT,
              side === option.value ? SEGMENT_ON : 'text-subtle',
            ]"
            :aria-pressed="side === option.value"
            @click="go({ rel: option.value, only: undefined })"
          >
            {{ option.label }}
          </button>
        </div>
        <div
          v-if="keys.length > 1"
          class="flex gap-2 items-center text-14"
          role="group"
          aria-label="至少几人"
        >
          <span class="text-subtle">至少</span>
          <button
            type="button"
            :class="STEP"
            aria-label="减少"
            :disabled="min <= 1"
            @click="step(-1)"
          >
            −
          </button>
          <output
            class="font-semibold text-center min-w-[1.5em] tabular-nums"
            aria-live="polite"
            >{{ min }}</output
          >
          <button
            type="button"
            :class="STEP"
            aria-label="增加"
            :disabled="min >= keys.length"
            @click="step(1)"
          >
            +
          </button>
          <span class="text-subtle">人</span>
        </div>
        <!-- Refresh keeps to the row's trailing end. -->
        <RefreshButton
          v-if="keys.length"
          class="ml-auto"
          :busy="loading && !!data"
          @refresh="load"
        />
      </div>
      <CompareCombos
        v-if="data && data.combos.length"
        :data="data"
        :accounts="accounts"
        :selected="only ? subsetKey(only) : undefined"
        @pick="pick"
      />
      <ViewerBar
        v-model:dim="dim"
        :viewer="viewer"
        :info="data?.viewer"
        :marked="marked"
        @change="setViewer"
      />
      <div class="flex flex-wrap gap-2 items-center">
        <p
          class="total mx-1 my-0 flex flex-1 flex-wrap gap-2 items-center tabular-nums text-14"
        >
          <template v-if="data"
            >{{ formatCount(data.total) }}个账号<button
              v-if="onlyText"
              type="button"
              class="only text-link px-2.5 rounded-3.5 bg-card min-h-7 shadow-[inset_0_0_0_1px_var(--separator)] text-13"
              :aria-label="`${onlyText}，显示全部组合`"
              @click="pick(undefined)"
            >
              {{ onlyText }} ×
            </button></template
          >
          <Spinner v-if="loading" label="正在加载" class="text-subtle" />
        </p>
        <AppLink
          v-if="keys.length"
          class="text-link px-3 inline-flex min-h-8.5 items-center text-14"
          :to="libraryRoute"
        >
          在收藏库中查看
        </AppLink>
        <div
          class="p-0.5 rounded-4.25 bg-fill inline-flex gap-0.5"
          role="group"
          aria-label="显示方式"
        >
          <button
            type="button"
            :class="[SEGMENT, mode === 'grid' ? SEGMENT_ON : 'text-subtle']"
            :aria-pressed="mode === 'grid'"
            @click="go({ view: undefined })"
          >
            列表
          </button>
          <button
            type="button"
            :class="[SEGMENT, mode === 'graph' ? SEGMENT_ON : 'text-subtle']"
            :aria-pressed="mode === 'graph'"
            :disabled="!!canvasError"
            @click="go({ view: 'graph' })"
          >
            图谱
          </button>
        </div>
      </div>
      <LoadError v-if="error" :error="error" @retry="load" />
      <p
        v-if="canvasError"
        class="m-0 px-inset py-3 rounded text-15"
        :class="FRAME"
        role="alert"
      >
        {{ canvasError }}
      </p>
    </div>

    <div
      ref="stage"
      class="stage rounded relative overflow-hidden"
      :class="FRAME"
      :style="{ height: `${height}px` }"
    >
      <div
        v-show="mode === 'graph'"
        ref="surface"
        class="surface inset-0 absolute touch-none"
      />
      <div
        v-if="mode === 'grid'"
        class="person-grid px-2 pb-24 pt-2 overscroll-contain inset-0 absolute overflow-y-auto"
      >
        <p
          v-if="data && !data.total && !loading"
          class="text-subtle mx-0 my-6 text-center"
        >
          没有符合条件的账号
        </p>
        <ul
          class="m-0 p-0 list-none gap-1 grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))]"
        >
          <li v-for="item in items" :key="item.key">
            <button
              type="button"
              class="person px-1 py-2 text-center rounded-xl pressable flex flex-col gap-1 w-full items-center"
              :class="{ 'bg-fill': item.key === selected }"
              @click="choose(item.key, $event)"
              @auxclick="choose(item.key, $event)"
            >
              <span
                class="avatar inline-grid relative [&_.viewer-mark]:(right--0.75 top--0.75 absolute)"
                :class="dim && !!marked && !item.viewer && 'faded opacity-25'"
                ><MiniAvatar :view="item" :size="52" /><ViewerMark
                  v-if="item.viewer"
                  :relation="item.viewer"
              /></span>
              <span
                class="name leading-[1.3] max-w-full [word-break:break-word] line-clamp-2 text-13"
                :lang="item.lang"
                >{{ item.label }}</span
              >
              <span
                class="flex gap-0.5 items-center"
                :aria-label="labels(item.of)"
              >
                <MiniAvatar
                  v-for="i in item.of.slice(0, BADGES)"
                  :key="i"
                  :view="accounts[i]!"
                  :size="16"
                />
                <span v-if="item.of.length > BADGES" class="text-subtle text-11"
                  >+{{ item.of.length - BADGES }}</span
                >
              </span>
            </button>
          </li>
        </ul>
      </div>
      <SkeletonBox
        v-if="!data && loading"
        class="inset-0 absolute rounded-none!"
        height="100%"
        role="status"
        aria-label="正在读取关系"
      />
      <div
        v-if="mode === 'graph' && data && !canvasError"
        class="zoom rounded-2.5 bg-card flex-col hidden shadow-[0_2px_12px_rgba(0,0,0,0.16)] right-2 top-2 absolute z-1 overflow-hidden [@media(hover:hover)_and_(pointer:fine)]:flex"
        role="group"
        aria-label="缩放"
      >
        <button
          type="button"
          :class="ZOOM"
          aria-label="放大"
          title="放大"
          @click="canvas?.zoomIn()"
        >
          <span class="i-lucide-plus size-4.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          :class="ZOOM"
          aria-label="缩小"
          title="缩小"
          @click="canvas?.zoomOut()"
        >
          <span class="i-lucide-minus size-4.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          :class="ZOOM"
          aria-label="显示全部"
          title="显示全部"
          @click="canvas?.fit()"
        >
          <span class="i-lucide-maximize size-4.5" aria-hidden="true" />
        </button>
      </div>
      <div
        class="flex flex-col gap-2 pointer-events-none items-center inset-x-2 bottom-2 absolute z-1 [&>*]:pointer-events-auto"
      >
        <button
          v-if="data && items.length < data.total"
          type="button"
          class="more text-link px-4 rounded-4.5 bg-card min-h-9 shadow-[0_2px_12px_rgba(0,0,0,0.16)] text-14 disabled:opacity-60"
          :disabled="loading"
          @click="more"
        >
          显示更多<span class="text-subtle ml-1"
            >{{ formatCount(items.length) }} /
            {{ formatCount(data.total) }}</span
          >
        </button>
        <GraphNodeCard
          v-if="selectedView"
          class="mx-auto max-w-120 w-full self-stretch"
          :view="selectedView"
          :show-sensitive="showSensitive"
          :viewer-name="viewerName"
          @close="selected = undefined"
        >
          <span v-if="why" class="why mt-1 text-13">{{ why }}</span>
        </GraphNodeCard>
      </div>
    </div>
  </div>
</template>
