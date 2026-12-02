<script setup vapor lang="ts">
import { computed, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import { errorText, type FollowGraph } from '../api'
import { useGraphCanvas } from '../composables/useGraphCanvas'
import { useRetry } from '../composables/useRetry'
import { useViewer } from '../composables/useViewer'
import { useEntryState } from '../entry-state'
import {
  GRAPH_PAGE,
  graphGroups,
  graphKinds,
  graphModel,
  kindLabels,
  listsText,
  type GraphKind,
} from '../graph'
import { rememberCenter } from '../graph-center'
import { readAccountGraph, readGraph } from '../reads'
import { perspectiveName } from '../relation-filter'
import { shareSlug } from '../share'
import { formatCount } from '../trends'
import GraphNodeCard from './GraphNodeCard.vue'
import PerspectivePicker from './PerspectivePicker.vue'
import AppLink from './ui/AppLink.vue'
import LoadError from './ui/LoadError.vue'
import RefreshButton from './ui/RefreshButton.vue'
import SkeletonBox from './ui/SkeletonBox.vue'
import Spinner from './ui/Spinner.vue'
import ViewerBar from './ViewerBar.vue'
import ViewerMark from './ViewerMark.vue'
// Relation graph: a profile, the accounts it follows and that follow it, and the
// follows among them, drawn with sigma (the renderer loads with this page),
// or listed by kind. The owner may mark the accounts by another account's
// follows (the viewer) and compare the profile with others. The profile is
// a saved collection (`id`), or under Relations any account by its key (`center`).
const props = defineProps<{
  id?: string
  center?: string
  showSensitive?: boolean
}>()
const graph = shallowRef<FollowGraph>()
const error = shallowRef('')
const loading = shallowRef(false)
// The kinds and the mode chosen are not in the address: the page of history
// keeps them.
const graphOf = () => props.id ?? props.center ?? ''
const kinds = useEntryState<GraphKind[]>(`graph-kinds:${graphOf()}`, [
  ...graphKinds,
])
const limit = shallowRef(GRAPH_PAGE)
/** The node tapped, by its entity id. */
const selected = shallowRef<string>()
const mode = useEntryState<'graph' | 'list'>(`graph-mode:${graphOf()}`, 'graph')
const modes = [
  { value: 'graph', label: '图谱' },
  { value: 'list', label: '列表' },
] as const
const shared = computed(() => !!shareSlug.value)
const { viewer, ready, setViewer } = useViewer()
/** Accounts the viewer has no relation to fade. */
const dim = shallowRef(false)
let controller = new AbortController()
async function load() {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  loading.value = true
  try {
    const all = kinds.value.length === graphKinds.length
    // An account marked by its own follows would only repeat the rings.
    const marking = viewer.value && viewer.value !== props.center
    const options = {
      ...(all ? {} : { kinds: kinds.value }),
      limit: limit.value,
      ...(marking ? { viewer: viewer.value } : {}),
    }
    const result = props.center
      ? await readAccountGraph(props.center, options, signal)
      : await readGraph(props.id ?? '', options, signal)
    if (signal.aborted) return
    graph.value = result
    error.value = ''
    // Relations opens on it next time, unless the owner's own account leads.
    const center = result.nodes[0]?.key
    if (center && !shared.value) rememberCenter(center)
  } catch (e) {
    if (!signal.aborted) error.value = errorText(e)
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
// The first read waits for the viewer, so the graph comes marked at once.
watch(
  () => (ready.value ? props.center || props.id || '' : ''),
  (id) => {
    if (!id) return
    graph.value = undefined
    selected.value = undefined
    kinds.value = [...graphKinds]
    limit.value = GRAPH_PAGE
    void load()
  },
  { immediate: true },
)
watch(viewer, () => {
  if (graph.value) void load()
})
function toggle(kind: GraphKind) {
  kinds.value = kinds.value.includes(kind)
    ? kinds.value.filter((k) => k !== kind)
    : graphKinds.filter((k) => k === kind || kinds.value.includes(k))
  limit.value = GRAPH_PAGE
  void load()
}
function more() {
  limit.value += GRAPH_PAGE
  void load()
}
onUnmounted(() => controller.abort())

const model = computed(() =>
  graphModel(graph.value, { showSensitive: props.showSensitive }),
)
/** Accounts shown besides the center. */
const shown = computed(() => Math.max(0, model.value.nodes.length - 1))
const groups = computed(() => graphGroups(model.value))
const lists = computed(() => listsText(graph.value?.lists))
const marked = computed(
  () => model.value.nodes.filter((view) => view.viewer).length,
)
const viewerName = computed(() =>
  graph.value?.viewer
    ? perspectiveName(graph.value.viewer.key, graph.value.viewer)
    : '',
)
const selectedView = computed(() =>
  model.value.nodes.find((node) => node.key === selected.value),
)
/** Avatars in the list that failed to load, shown by their initial instead. */
const broken = shallowRef(new Set<string>())
function brokenImage(key: string) {
  broken.value = new Set(broken.value).add(key)
}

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
  mode,
  dim: computed(() => dim.value && marked.value > 0),
})
watch(canvasError, (value) => {
  if (value) mode.value = 'list'
})

/** Compare: other accounts to compare this one with. */
const comparing = shallowRef(false)
const others = shallowRef<string[]>([])
const centerKey = computed(() => graph.value?.nodes[0]?.key ?? '')
const compareRoute = computed(() => ({
  name: 'compare',
  query: {
    rel_of: [centerKey.value, ...others.value],
    ...(viewer.value ? { viewer: viewer.value } : {}),
  },
}))
// Not read: read again when it may work now.
useRetry(() => !!error.value && !loading.value, load)

// A kind's colour in the chips, the list's headings and avatar rings.
const DOT: Record<GraphKind, string> = {
  following: 'bg-[#2f7fd8]',
  followers: 'bg-[#d9822b]',
  mutual: 'bg-[#2e9e5b]',
}
const RING: Record<GraphKind, string> = {
  following: '[--ring:#2f7fd8]',
  followers: '[--ring:#d9822b]',
  mutual: '[--ring:#2e9e5b]',
}
const PILL = 'min-h-8.5 rounded-4.25 px-3.5 text-14'
const PILL_OUTLINE =
  'bg-card text-link shadow-[inset_0_0_0_1px_var(--separator)]'
const GO =
  'inline-flex items-center bg-link text-[#fff] font-semibold disabled:opacity-40'
const ZOOM =
  'size-9 grid place-items-center text-text pressable [&+button]:shadow-[inset_0_1px_0_var(--separator)]'
const FRAME = 'bg-card shadow-[0_0_0_1px_var(--card-edge)]'
</script>

<template>
  <div class="graph-page px-gutter">
    <div ref="controls" class="pb-2">
      <div class="flex gap-2 items-start">
        <div
          class="flex flex-1 flex-wrap gap-2 min-w-0 items-center"
          role="group"
          aria-label="显示的账号"
        >
          <button
            v-for="kind in graphKinds"
            :key="kind"
            type="button"
            class="chip px-3 rounded-4.25 bg-card inline-flex gap-1.5 min-h-8.5 items-center text-14"
            :class="
              kinds.includes(kind)
                ? 'text-text shadow-[inset_0_0_0_1.5px_currentColor]'
                : 'text-subtle shadow-[inset_0_0_0_1px_var(--separator)]'
            "
            :aria-pressed="kinds.includes(kind)"
            @click="toggle(kind)"
          >
            <span
              class="rounded-full size-2"
              :class="kinds.includes(kind) ? DOT[kind] : 'bg-fill'"
              aria-hidden="true"
            />{{ kindLabels[kind]
            }}<span v-if="graph" class="text-subtle ml-1 tabular-nums">{{
              formatCount(graph.kinds[kind])
            }}</span>
          </button>
          <Spinner
            v-if="loading && graph"
            label="正在加载"
            class="text-subtle"
          />
        </div>
        <div
          class="modes p-0.5 rounded-4.25 bg-fill inline-flex flex-none gap-0.5"
          role="group"
          aria-label="显示方式"
        >
          <button
            v-for="option in modes"
            :key="option.value"
            type="button"
            class="px-3 rounded-3.75 min-h-7.5 text-14 disabled:opacity-40"
            :class="
              mode === option.value
                ? 'bg-card text-text font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
                : 'text-subtle'
            "
            :aria-pressed="mode === option.value"
            :disabled="option.value === 'graph' && !!canvasError"
            @click="mode = option.value"
          >
            {{ option.label }}
          </button>
        </div>
        <RefreshButton :busy="loading && !!graph" @refresh="load" />
      </div>
      <p
        v-if="lists"
        class="lists text-subtle leading-[1.5] mx-1 mb-0 mt-2 text-13"
      >
        {{ lists }}
      </p>
      <template v-if="!shared">
        <ViewerBar
          v-model:dim="dim"
          :viewer="viewer"
          :info="graph?.viewer"
          :marked="marked"
          @change="setViewer"
        />
        <div
          v-if="graph && centerKey"
          class="compare mt-2 flex flex-wrap gap-2 items-center"
        >
          <button
            v-if="!comparing"
            type="button"
            class="compare-start"
            :class="[PILL, PILL_OUTLINE]"
            @click="comparing = true"
          >
            对比
          </button>
          <template v-else>
            <div
              class="rounded flex-[1_1_13.75rem] min-w-0 overflow-hidden"
              :class="FRAME"
            >
              <PerspectivePicker
                v-model="others"
                label="对比"
                empty=""
                :exclude="[centerKey]"
              />
            </div>
            <AppLink
              v-if="others.length"
              :class="['compare-go', PILL, GO]"
              :to="compareRoute"
            >
              对比{{ others.length + 1 }}个账号
            </AppLink>
            <button
              v-else
              type="button"
              :class="['compare-go', PILL, GO]"
              disabled
            >
              对比1个账号
            </button>
            <button
              type="button"
              :class="[PILL, PILL_OUTLINE]"
              @click="((comparing = false), (others = []))"
            >
              取消
            </button>
          </template>
        </div>
      </template>
      <LoadError v-if="error" :error="error" @retry="load" />
      <p
        v-if="canvasError"
        class="m-0 mt-2 px-inset py-3 rounded text-15"
        :class="FRAME"
        role="alert"
      >
        {{ canvasError }}
      </p>
    </div>
    <div
      ref="stage"
      class="rounded relative overflow-hidden"
      :class="FRAME"
      :style="{ height: `${height}px` }"
    >
      <div
        v-show="mode === 'graph'"
        ref="surface"
        class="surface inset-0 absolute touch-none"
      />
      <div
        v-if="mode === 'list'"
        class="list px-2 pb-24 pt-1 overscroll-contain inset-0 absolute overflow-y-auto"
      >
        <section v-for="group in groups" :key="group.kind">
          <h2
            class="font-semibold mx-2 mb-1.5 mt-3 flex gap-1.5 items-center text-15"
          >
            <span
              class="rounded-full size-2"
              :class="DOT[group.kind]"
              aria-hidden="true"
            />{{ kindLabels[group.kind]
            }}<span class="text-subtle ml-1 tabular-nums">{{
              formatCount(group.nodes.length)
            }}</span>
          </h2>
          <ul
            class="m-0 p-0 list-none gap-1 grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))]"
          >
            <li v-for="view in group.nodes" :key="view.key">
              <button
                type="button"
                class="person px-1 py-2 text-center rounded-xl pressable flex flex-col gap-1 w-full items-center"
                :class="{ 'on bg-fill': view.key === selected }"
                @click="choose(view.key, $event)"
                @auxclick="choose(view.key, $event)"
              >
                <span
                  class="avatar rounded-full bg-fill grid size-13 shadow-[0_0_0_2px_var(--card),0_0_0_4px_var(--ring)] place-items-center relative [&_.viewer-mark]:(right--0.75 top--0.75 absolute)"
                  :class="[
                    RING[group.kind],
                    dim && !!marked && !view.viewer && 'faded opacity-25',
                  ]"
                >
                  <img
                    v-if="view.image && !broken.has(view.key)"
                    :src="view.image"
                    class="rounded-full size-full object-cover"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerpolicy="no-referrer"
                    @error="brokenImage(view.key)"
                  />
                  <span
                    v-else
                    class="initial font-semibold text-20"
                    aria-hidden="true"
                    >{{ view.initial }}</span
                  >
                  <ViewerMark v-if="view.viewer" :relation="view.viewer" />
                </span>
                <span
                  class="name leading-[1.3] mt-1 max-w-full [word-break:break-word] line-clamp-2 text-13"
                  :lang="view.lang"
                  >{{ view.label }}</span
                >
                <span
                  v-if="view.node.followers !== undefined"
                  class="followers text-subtle tabular-nums text-11"
                  >粉丝{{ formatCount(view.node.followers) }}</span
                >
              </button>
            </li>
          </ul>
        </section>
      </div>
      <SkeletonBox
        v-if="!graph && loading"
        class="inset-0 absolute rounded-none!"
        height="100%"
        role="status"
        aria-label="正在读取关系"
      />
      <div
        v-if="mode === 'graph' && graph && !canvasError"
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
          v-if="graph && shown < graph.total"
          type="button"
          class="more text-link px-4 rounded-4.5 bg-card min-h-9 shadow-[0_2px_12px_rgba(0,0,0,0.16)] text-14 disabled:opacity-60"
          :disabled="loading"
          @click="more"
        >
          显示更多<span class="text-subtle ml-1 tabular-nums"
            >{{ formatCount(shown) }} / {{ formatCount(graph.total) }}</span
          >
        </button>
        <GraphNodeCard
          v-if="selectedView"
          class="mx-auto max-w-120 w-full self-stretch"
          :view="selectedView"
          :show-sensitive="showSensitive"
          :viewer-name="viewerName"
          @close="selected = undefined"
        />
      </div>
    </div>
  </div>
</template>
