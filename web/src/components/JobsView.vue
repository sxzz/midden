<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { call, client } from '../api'
import { useNow } from '../composables/useNow'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import { useStale } from '../composables/useStale'
import { toastFailure } from '../composables/useToast'
import {
  jobTypeLabel,
  queueStatus,
  rateLimitAfter,
  rateLimitName,
  slowQueryText,
  webLatency,
} from '../jobs'
import { initiatorName } from '../user'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import LoadError from './ui/LoadError.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'

// Settings -> Admin Panel -> Background Jobs: what the worker is doing and how far behind
// it is; pausing all of it, or the job types that only tidy up; the APIs
// that rate-limited us, whose jobs wait for the end; how fast the web
// process has answered lately, and the read queries that were slow. Read
// again every few seconds while open.
const REFRESH = 5000
// The app's shared clock, so a limit's end and its time left agree.
const now = useNow()
const busy = shallowRef(false)
let timer: ReturnType<typeof setInterval> | undefined
// Each read every few seconds replaces the last in place; until the first
// answer a skeleton holds its place, and a failed read keeps the last one
// on screen with a line saying why.
const {
  data: state,
  error,
  pending,
  load: read,
} = useStale(() => call(client.queue.$get()))
// Slow queries, read alongside and kept the same way: the list stays as it
// was while the next read runs or if it fails.
const {
  data: slow,
  pending: slowPending,
  load: readSlow,
} = useStale(() => call(client.queue['slow-queries'].$get()))
async function load() {
  await Promise.all([read(), readSlow()])
}
onShown(
  () => {
    void load()
    timer = setInterval(load, REFRESH)
  },
  () => clearInterval(timer),
)

async function save(json: { paused?: boolean; types?: string[] }) {
  if (busy.value) return
  busy.value = true
  try {
    state.value = await call(
      client.queue.control.$put({
        json: json as Parameters<typeof client.queue.control.$put>[0]['json'],
      }),
    )
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
// Ends a limit early: its jobs run at once, and an API still limiting us
// says so again.
async function clearLimit(scope: string) {
  if (busy.value) return
  busy.value = true
  try {
    state.value = await call(
      client.queue['rate-limits'].clear.$post({ json: { scope } }),
    )
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
function toggleType(type: string) {
  const types = state.value?.control.types ?? []
  void save({
    types: types.includes(type)
      ? types.filter((t) => t !== type)
      : [...types, type],
  })
}

const status = computed(() => state.value && queueStatus(state.value))
const slowQueries = computed(() =>
  (slow.value?.items ?? []).map((q) => ({
    id: q.id,
    ...slowQueryText(q),
  })),
)
const latency = computed(() => state.value?.web && webLatency(state.value.web))
// Not read: read again when it may work now.
useRetry(() => !!error.value, load)
const LINE =
  'ml-inset flex justify-between gap-3 py-3 pl-0 pr-inset text-15 shadow-[inset_0_1px_0_var(--separator)] first:shadow-none'
const FIGURES = 'text-subtle tabular-nums text-right'
// A row that states something and is not pressed; a button of its own, where
// it has one, comes after the value.
const STATE =
  'hairline-between flex min-h-12 items-center gap-3 pl-inset py-1.5 text-16 [--hairline-start:var(--inset)]'
const VALUE = 'flex flex-none items-center gap-1.5 text-15 text-subtle'
const DOT = 'size-2 rounded-full'
const TONES = {
  ok: 'bg-[#34c759]',
  slowed: 'bg-[#ff9500]',
  paused: 'bg-subtle',
  failed: 'bg-destructive',
} as const
/** A job type's own setting, and what pausing everything does to it. */
function typeStatus(type: string) {
  if (state.value?.control.types.includes(type))
    return { label: '已暂停', tone: 'paused' } as const
  return state.value?.control.paused
    ? ({ label: '随全部暂停', tone: 'paused' } as const)
    : ({ label: '运行中', tone: 'ok' } as const)
}
</script>

<template>
  <LoadError v-if="error" :error="error" @retry="load" />
  <template v-if="pending">
    <SkeletonRows :rows="2" label="正在读取后台任务" />
    <SkeletonRows title :rows="3" />
    <SkeletonRows title :rows="2" />
  </template>
  <template v-else-if="state">
    <ListSection>
      <div v-if="status" class="worker pr-inset" :class="STATE" role="status">
        <span class="flex-1 min-w-0"
          >后台进程<small
            v-if="status.detail"
            class="text-subtle block text-13"
            >{{ status.detail }}</small
          ></span
        >
        <span :class="[VALUE, status.tone === 'failed' && '!text-destructive']"
          ><span :class="[DOT, TONES[status.tone]]" aria-hidden="true" />{{
            status.label
          }}</span
        >
      </div>
      <ListButton
        :label="state.control.paused ? '全部继续' : '暂停全部'"
        :disabled="busy"
        @select="save({ paused: !state.control.paused })"
      />
    </ListSection>
    <ListSection title="按类型暂停">
      <div
        v-for="type in state.pausable"
        :key="type"
        class="job-type"
        :class="STATE"
      >
        <span class="flex-1 min-w-0">{{ jobTypeLabel(type) }}</span>
        <span :class="VALUE"
          ><span
            :class="[DOT, TONES[typeStatus(type).tone]]"
            aria-hidden="true"
          />{{ typeStatus(type).label }}</span
        >
        <button
          type="button"
          class="row-action text-link"
          :aria-label="`${state.control.types.includes(type) ? '继续' : '暂停'}${jobTypeLabel(type)}`"
          :disabled="busy"
          @click="toggleType(type)"
        >
          {{ state.control.types.includes(type) ? '继续' : '暂停' }}
        </button>
      </div>
    </ListSection>
    <ListSection v-if="state.rate_limits.length" title="限流">
      <div
        v-for="limit in state.rate_limits"
        :key="limit.scope"
        class="limit"
        :class="STATE"
      >
        <span class="flex-1 min-w-0 wrap-anywhere"
          >{{ rateLimitName(limit)
          }}<small class="text-subtle block text-13"
            ><TimeText :at="limit.until" seconds />{{
              rateLimitAfter(limit, now)
            }}
            · 等待{{ limit.waiting }}</small
          ></span
        >
        <button
          type="button"
          class="row-action text-link"
          :aria-label="`解除${rateLimitName(limit)}的限流`"
          :disabled="busy"
          @click="clearLimit(limit.scope)"
        >
          解除
        </button>
      </div>
    </ListSection>
    <ListSection v-if="state.backlog.length" title="队列">
      <div v-for="row in state.backlog" :key="row.type" :class="LINE">
        <span>{{ jobTypeLabel(row.type) }}</span>
        <span :class="FIGURES"
          >等待{{ row.waiting
          }}<template v-if="row.running"> · 进行中{{ row.running }}</template
          ><template v-if="row.paused"> · 暂停{{ row.paused }}</template></span
        >
      </div>
    </ListSection>
    <!-- Whom the jobs are for (Q147): each user, or maintenance's. -->
    <ListSection v-if="state.initiators.length" title="发起者">
      <div
        v-for="row in state.initiators"
        :key="row.by?.id ?? ''"
        :class="[LINE, 'initiator']"
      >
        <span>{{ initiatorName(row.by) }}</span>
        <span :class="FIGURES"
          >等待{{ row.waiting
          }}<template v-if="row.running"> · 进行中{{ row.running }}</template
          ><template v-if="row.paused"> · 暂停{{ row.paused }}</template></span
        >
      </div>
    </ListSection>
    <ListSection v-if="latency" title="网页响应（最近1分钟）">
      <p class="m-0" :class="LINE">{{ latency.requests }}</p>
      <p class="m-0" :class="LINE">{{ latency.lag }}</p>
      <p v-if="latency.slow" class="m-0" :class="LINE">{{ latency.slow }}</p>
    </ListSection>
  </template>
  <SkeletonRows v-if="slowPending" title :rows="2" />
  <ListSection v-else-if="slow" title="慢查询（300 ms以上）">
    <p v-if="!slowQueries.length" class="m-0" :class="LINE">无</p>
    <div
      v-for="q in slowQueries"
      :key="q.id"
      class="slow ml-inset py-2.5 pl-0 pr-inset shadow-[inset_0_1px_0_var(--separator)] first:shadow-none"
    >
      <p class="m-0 flex gap-3 justify-between text-15">
        <span><TimeText :at="q.at" seconds /> · {{ q.route }}</span>
        <span :class="FIGURES">{{ q.figures }}</span>
      </p>
      <p
        class="text-subtle font-[ui-monospace,monospace] mx-0 mb-0 mt-1 truncate text-12"
      >
        {{ q.query }}
      </p>
    </div>
  </ListSection>
</template>
