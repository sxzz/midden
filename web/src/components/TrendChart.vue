<script setup vapor lang="ts">
import {
  computed,
  onMounted,
  onUnmounted,
  shallowRef,
  useTemplateRef,
} from 'vue'
import {
  formatTrendChange,
  formatValue,
  frame,
  geometry,
  nearest,
  type Trend,
} from '../trends'
import TimeText from './ui/TimeText.vue'
const props = defineProps<{
  trend: Trend
  /** The capture being inspected on any chart of the page. */
  selectedId?: string
}>()
const emit = defineEmits<{ inspect: [id: string | undefined] }>()
const HEIGHT = 132
const plot = useTemplateRef<HTMLDivElement>('plot')
// Drawn in real pixels rather than a stretched viewBox, so lines and labels
// keep their size at any width.
const width = shallowRef(320)
let observer: ResizeObserver | undefined
onMounted(() => {
  const el = plot.value
  if (!el) return
  if (el.clientWidth) width.value = el.clientWidth
  if (typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width) width.value = entry.contentRect.width
  })
  observer.observe(el)
})
onUnmounted(() => observer?.disconnect())
const box = computed(() => frame(width.value, HEIGHT))
const shape = computed(() => geometry(props.trend, box.value))
const last = computed(() => props.trend.points.length - 1)
const active = computed(() =>
  props.selectedId
    ? props.trend.points.findIndex((p) => p.id === props.selectedId)
    : -1,
)
const shown = computed(
  () => props.trend.points[active.value < 0 ? last.value : active.value]!,
)
// Every reading gets a dot while there is room for them to stay apart.
const dots = computed(
  () => props.trend.points.length * 16 <= box.value.right - box.value.left,
)
function pick(event: PointerEvent) {
  const rect = plot.value!.getBoundingClientRect()
  const index = nearest(shape.value.xs, event.clientX - rect.left)
  emit('inspect', props.trend.points[index]?.id)
}
function move(event: PointerEvent) {
  // A mouse inspects as it hovers; a finger only while it is down.
  if (event.pointerType === 'mouse' || event.buttons) pick(event)
}
function leave(event: PointerEvent) {
  if (event.pointerType === 'mouse') emit('inspect', undefined)
}
function key(event: KeyboardEvent) {
  const from = active.value < 0 ? last.value : active.value
  const to =
    event.key === 'ArrowLeft'
      ? Math.max(0, from - 1)
      : event.key === 'ArrowRight'
        ? Math.min(last.value, from + 1)
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? last.value
            : undefined
  if (event.key === 'Escape') emit('inspect', undefined)
  else if (to !== undefined) {
    event.preventDefault()
    emit('inspect', props.trend.points[to]!.id)
  }
}
</script>

<template>
  <article
    class="trend px-inset pb-2 pt-3 card-surface min-w-0 [--series:#2a78d6] dark:[--series:#3987e5]"
  >
    <header class="gap-x-3 grid grid-cols-[1fr_auto] items-baseline">
      <h3 class="label text-subtle font-normal m-0 text-15">
        {{ trend.label }}
      </h3>
      <p
        class="value leading-[1.2] font-semibold m-0 col-[2] row-[1/span_2] self-center text-22"
      >
        {{ formatValue(trend, shown.value) }}
      </p>
      <p class="meta text-subtle m-0 tabular-nums text-13">
        <TimeText
          v-if="active >= 0"
          :at="shown.at"
          :form="trend.daily ? 'day' : 'short'"
        /><template v-else>期间 {{ formatTrendChange(trend) }}</template>
      </p>
    </header>
    <div
      ref="plot"
      class="plot mr-[calc(var(--inset)*-1+0.25rem)] mt-2 cursor-crosshair select-none [touch-action:pan-y] focus-visible:rounded-md"
      tabindex="0"
      :aria-label="`${trend.label}趋势，左右方向键查看${trend.daily ? '每天' : '每次抓取'}`"
      @pointerdown="pick"
      @pointermove="move"
      @pointerleave="leave"
      @pointercancel="emit('inspect', undefined)"
      @keydown="key"
    >
      <svg
        class="block overflow-visible"
        :width="box.width"
        :height="box.height"
        :viewBox="`0 0 ${box.width} ${box.height}`"
        aria-hidden="true"
      >
        <g class="[shape-rendering:crispEdges] stroke-separator">
          <line
            v-for="tick in shape.ticks"
            :key="tick.value"
            :x1="box.left"
            :x2="box.right"
            :y1="tick.y"
            :y2="tick.y"
          />
        </g>
        <g class="fill-subtle tabular-nums text-11">
          <text
            v-for="tick in shape.ticks"
            :key="tick.value"
            :x="box.width"
            :y="tick.y"
            text-anchor="end"
            dominant-baseline="middle"
          >
            {{ tick.label }}
          </text>
          <text :x="box.left" :y="box.height - 4">{{ shape.start }}</text>
          <text :x="box.right" :y="box.height - 4" text-anchor="end">
            {{ shape.end }}
          </text>
        </g>
        <line
          v-if="active >= 0"
          class="crosshair [shape-rendering:crispEdges] stroke-subtle"
          :x1="shape.xs[active]"
          :x2="shape.xs[active]"
          :y1="box.top - 4"
          :y2="box.bottom"
        />
        <path
          class="line fill-none stroke-[var(--series)] stroke-2 stroke-cap-round stroke-join-round"
          :d="shape.path"
        />
        <template v-if="dots">
          <circle
            v-for="(x, i) in shape.xs"
            :key="trend.points[i]!.id"
            class="fill-[var(--series)] stroke-2 stroke-card"
            :cx="x"
            :cy="shape.ys[i]"
            r="4"
          />
        </template>
        <circle
          class="fill-[var(--series)] stroke-2 stroke-card"
          :cx="shape.xs[active < 0 ? last : active]"
          :cy="shape.ys[active < 0 ? last : active]"
          r="4"
        />
      </svg>
    </div>
  </article>
</template>
