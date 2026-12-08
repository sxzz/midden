<script setup vapor lang="ts">
import { computed, onActivated, onUnmounted, shallowRef, watch } from 'vue'
import { errorText, type CountsSeries } from '../api'
import { useRetry } from '../composables/useRetry'
import { useEntryState } from '../entry-state'
import { readCounts } from '../reads'
import { axisDate, tableRows, trends } from '../trends'
import TrendChart from './TrendChart.vue'
import ChevronIcon from './ui/ChevronIcon.vue'
import LoadError from './ui/LoadError.vue'
import SkeletonBox from './ui/SkeletonBox.vue'
import TimeText from './ui/TimeText.vue'
const props = defineProps<{ id: string }>()
const GRID =
  'grid grid-cols-[repeat(auto-fill,minmax(min(100%,18.75rem),1fr))] gap-3 transition-opacity duration-200'
const CELL = 'border-b border-b-solid border-separator py-2 whitespace-nowrap'
const series = shallowRef<CountsSeries>()
const error = shallowRef('')
const loading = shallowRef(false)
/** The capture inspected on one chart, shown on every chart that read it. */
const selected = shallowRef<string>()
/**
 * The table repeats what the charts show, so it stays folded until asked;
 * the page of history keeps it open.
 */
const tableOpen = useEntryState(`trends-table:${props.id}`, false)
let controller = new AbortController()
async function load() {
  controller.abort()
  controller = new AbortController()
  const { signal } = controller
  loading.value = true
  try {
    const result = await readCounts(props.id, undefined, signal)
    if (signal.aborted) return
    series.value = result
    error.value = ''
  } catch (e) {
    if (!signal.aborted) error.value = errorText(e)
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
watch(
  () => props.id,
  () => {
    series.value = undefined
    selected.value = undefined
    void load()
  },
  { immediate: true },
)
// Kept in the navigation cache: coming back after a refresh shows its reading.
let mounted = false
onActivated(() => {
  if (mounted) void load()
  mounted = true
})
onUnmounted(() => controller.abort())
const list = computed(() => trends(series.value))
const rows = computed(() => tableRows(list.value))
const summary = computed(() => {
  const points = series.value?.points ?? []
  const first = Date.parse(points[0]?.observed_at ?? '')
  const last = Date.parse(points.at(-1)?.observed_at ?? '')
  if (!list.value.length || !Number.isFinite(first) || !Number.isFinite(last))
    return ''
  const span = last - first
  const range = `${axisDate(first, span)} – ${axisDate(last, span)}`
  return series.value?.truncated
    ? `最近${points.length}次抓取 · ${range}`
    : `${points.length}次抓取 · ${range}`
})
// A tap anywhere but a chart puts the charts back on their newest readings.
function release(event: PointerEvent) {
  if (!(event.target instanceof Element) || !event.target.closest('.plot'))
    selected.value = undefined
}
// Not read: read again when it may work now.
useRetry(() => !!error.value && !loading.value, load)
</script>

<template>
  <div class="px-gutter" @pointerdown="release">
    <LoadError v-if="error" :error="error" @retry="load" />
    <div
      v-if="!series && loading"
      role="status"
      aria-busy="true"
      aria-label="正在读取统计趋势"
    >
      <SkeletonBox class="mx-1 mb-2.5 mt-0.5" height="0.875rem" width="55%" />
      <div :class="GRID">
        <SkeletonBox v-for="i in 4" :key="i" height="12.25rem" />
      </div>
    </div>
    <template v-if="list.length">
      <p class="summary text-subtle mb-2 mt-0 px-1 text-13">{{ summary }}</p>
      <!-- A refetch keeps the charts in place, dimmed, rather than flashing. -->
      <div :class="[GRID, loading && 'opacity-60']">
        <TrendChart
          v-for="trend in list"
          :key="trend.key"
          :trend="trend"
          :selected-id="selected"
          @inspect="(id: string | undefined) => (selected = id)"
        />
      </div>
      <!-- Folds like the detail page's annotations row rather than a native
           disclosure, so both pages open things the same way. -->
      <div class="table-view mt-4 card-surface overflow-hidden">
        <button
          type="button"
          class="toggle text-text px-inset py-2.75 text-left pressable flex gap-3 min-h-12 w-full items-center text-16 focus-visible:outline-offset--2"
          :aria-expanded="tableOpen"
          :aria-controls="`trends-table-${id}`"
          @click="tableOpen = !tableOpen"
        >
          <span class="title">数据表</span>
          <span class="rows text-subtle text-right flex-1 min-w-0 truncate"
            >{{ rows.length }}行</span
          >
          <ChevronIcon :open="tableOpen" />
        </button>
        <div
          v-show="tableOpen"
          :id="`trends-table-${id}`"
          class="sheet relative before:(bg-separator h-px content-empty left-inset right-0 top-0 absolute)"
        >
          <div class="overflow-x-auto">
            <table class="w-full border-collapse tabular-nums text-13">
              <thead>
                <tr>
                  <th
                    scope="col"
                    :class="[
                      CELL,
                      'pl-inset pr-3 text-left text-subtle font-medium',
                    ]"
                  >
                    抓取时间
                  </th>
                  <th
                    v-for="trend in list"
                    :key="trend.key"
                    scope="col"
                    :class="[CELL, 'px-3 text-right text-subtle font-medium']"
                  >
                    {{ trend.label }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in rows"
                  :key="row.id"
                  class="[&:last-child>*]:border-b-0"
                >
                  <th
                    scope="row"
                    :class="[
                      CELL,
                      'pl-inset pr-3 text-left text-subtle font-normal',
                    ]"
                  >
                    <TimeText :at="row.at" />
                  </th>
                  <td
                    v-for="(value, i) in row.values"
                    :key="i"
                    :class="[CELL, 'px-3 text-right']"
                  >
                    {{ value }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
