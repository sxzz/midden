<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { longTime } from '../time'
import { initiatorName } from '../user'
import TimeText from './ui/TimeText.vue'
import type { HistoryPoint } from '../api'
const props = defineProps<{
  /**
   * Captures where the content or counts changed, newest first, as the API
   * pages them.
   */
  points: HistoryPoint[]
  /** Capture ids of the point shown and of the newest point. */
  selectedId: string
  latestId: string
  /** Older points remain to be loaded. */
  more: boolean
  loading?: boolean
  /** Names the slider for what changes across points. */
  label: string
}>()
const emit = defineEmits<{ select: [id: string]; more: [] }>()
// Oldest on the left, so dragging right moves forward in time.
const ordered = computed(() => props.points.toReversed())
// The point under the thumb, ahead of the one shown while it loads.
const current = shallowRef(props.selectedId)
watch(
  () => props.selectedId,
  (id) => (current.value = id),
)
const index = computed(() =>
  Math.max(
    0,
    ordered.value.findIndex((p) => p.capture_id === current.value),
  ),
)
const last = computed(() => ordered.value.length - 1)
const at = computed(() => ordered.value[index.value])
const latest = computed(() => at.value?.capture_id === props.latestId)
// One dot per point while they stay apart; past that the track says enough.
const MAX_TICKS = 60
const ticks = computed(() =>
  last.value > 0 && last.value < MAX_TICKS
    ? ordered.value.map((p, i) => ({ id: p.capture_id, at: i / last.value }))
    : [],
)
function move(event: Event) {
  const point = ordered.value[Number((event.target as HTMLInputElement).value)]
  if (!point || point.capture_id === current.value) return
  current.value = point.capture_id
  emit('select', point.capture_id)
}
// Resting on the oldest loaded point asks for the ones before it.
function settle() {
  if (index.value === 0 && props.more && !props.loading) emit('more')
}
</script>

<template>
  <div class="timeline px-inset pb-2.5 pt-3 [--thumb:1.375rem]">
    <p
      class="when mb-1.5 mt-0 flex gap-3 items-baseline justify-between text-15"
    >
      <strong class="font-semibold tabular-nums"
        ><TimeText :at="at?.observed_at" form="long"
      /></strong>
      <span class="text-subtle whitespace-nowrap text-13"
        >{{
          latest ? '最新版本' : `第${index + 1} / ${last + 1}次`
        }}<!-- Who captured this version (Q129); a share names nobody. --><template
          v-if="at && at.by !== undefined"
        >
          · <span class="by">由{{ initiatorName(at.by) }}采集</span></template
        ></span
      >
    </p>
    <div class="h-9 relative">
      <div
        class="pointer-events-none inset-x-[calc(var(--thumb)/2)] inset-y-0 absolute"
        aria-hidden="true"
      >
        <span
          v-for="tick in ticks"
          :key="tick.id"
          class="rounded-full bg-subtle size-1.5 left-[calc(var(--at)*100%)] top-1/2 absolute -ml-0.75 -mt-0.75"
          :class="tick.id === at?.capture_id ? 'opacity-0' : 'opacity-45'"
          :style="{ '--at': tick.at }"
        />
      </div>
      <input
        type="range"
        class="m-0 appearance-none bg-transparent h-9 w-full cursor-pointer [touch-action:pan-y] relative focus-visible:rounded-sm"
        min="0"
        :max="last"
        step="1"
        :value="index"
        :aria-label="label"
        :aria-valuetext="`${longTime(at?.observed_at)}${latest ? '，最新版本' : ''}`"
        @input="move"
        @change="settle"
      />
    </div>
    <p
      class="text-subtle m-0 flex min-h-7 items-center justify-between text-12"
    >
      <button
        v-if="more"
        type="button"
        class="text-link p-0 min-h-7 text-12 disabled:text-subtle"
        :disabled="loading"
        :aria-busy="loading"
        @click="emit('more')"
      >
        <!-- The label stays while it reads, so the line does not move. -->
        更早的记录
      </button>
      <span v-else><TimeText :at="ordered[0]?.observed_at" form="long" /></span>
      <span>最新</span>
    </p>
  </div>
</template>

<style scoped>
/* The range input's pseudo-elements: utilities cannot reach them. */
input[type='range']::-webkit-slider-runnable-track {
  height: 0.25rem;
  border-radius: 0.125rem;
  background: var(--fill);
}
input[type='range']::-moz-range-track {
  height: 0.25rem;
  border-radius: 0.125rem;
  background: var(--fill);
}
input[type='range']::-webkit-slider-thumb {
  width: var(--thumb);
  height: var(--thumb);
  margin-top: calc((0.25rem - var(--thumb)) / 2);
  border: 0;
  border-radius: 50%;
  background: var(--link);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
  -webkit-appearance: none;
}
input[type='range']::-moz-range-thumb {
  width: var(--thumb);
  height: var(--thumb);
  border: 0;
  border-radius: 50%;
  background: var(--link);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
}
</style>
