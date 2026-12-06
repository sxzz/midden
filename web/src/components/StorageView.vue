<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import {
  call,
  client,
  errorText,
  type StorageAlerts,
  type StorageReport,
} from '../api'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import { toastFailure } from '../composables/useToast'
import { useEntryState } from '../entry-state'
import { storageSize } from '../presentation'
import {
  count,
  gbMonths,
  gbValue,
  HISTORY_RANGES,
  historyIn,
  share,
  storageTrends,
  tenThousands,
  usd,
  type HistoryRange,
} from '../storage'
import { duration } from '../time'
import { formatCount } from '../trends'
import FolderNameSheet from './FolderNameSheet.vue'
import TrendChart from './TrendChart.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import LoadError from './ui/LoadError.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'

// Settings -> Admin Panel -> Storage Usage: R2 from Cloudflare's analytics with the
// month's bill, this machine's disk, the database's make-up, the daily
// history and the alert thresholds. Without the analytics only the local
// parts show.
const report = shallowRef<StorageReport>()
const error = shallowRef('')
const loading = shallowRef(false)
async function fetchReport(refresh = false) {
  report.value = await call(
    client.storage.$get({ query: refresh ? { refresh: '1' } : {} }),
  )
  error.value = ''
}
async function load(refresh = false) {
  loading.value = true
  try {
    await fetchReport(refresh)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
  watchJob()
}

// Recount asks the worker, which reads the database's make-up in its own
// time; the page looks again every few seconds until the request is gone.
const JOB_POLL = 2000
let shown = false
let timer: ReturnType<typeof setTimeout> | undefined
function watchJob() {
  clearTimeout(timer)
  if (!shown || !report.value?.composition_job) return
  timer = setTimeout(async () => {
    try {
      await fetchReport()
    } catch {
      // The next look tries again.
    }
    watchJob()
  }, JOB_POLL)
}
const requesting = shallowRef(false)
async function recompute() {
  if (requesting.value || !report.value) return
  requesting.value = true
  try {
    const composition_job = await call(client.storage.composition.$post())
    report.value = { ...report.value, composition_job }
    watchJob()
  } catch (e) {
    toastFailure(e)
  } finally {
    requesting.value = false
  }
}
onShown(
  () => {
    shown = true
    void load()
  },
  () => {
    shown = false
    clearTimeout(timer)
  },
)

const r2 = computed(() => report.value?.r2 ?? undefined)
const cost = computed(() => report.value?.cost ?? undefined)
const local = computed(() => report.value?.local)
/** With R2 as the media store, thumbnails are there once uploaded. */
const remote = computed(() => report.value?.media_store === 'r2')
const thumbnails = computed(() => report.value?.thumbnails)
const composition = computed(() => report.value?.composition ?? undefined)
const counting = computed(() => !!report.value?.composition_job)

/** `11-21 – 12-21`: as Cloudflare shows a cycle, its end being the next start. */
const cyclePeriod = computed(() => {
  const c = cost.value
  return c ? `${c.start.slice(5)} – ${c.end.slice(5)}` : ''
})
const anchored = computed(() => !!report.value?.billing.anchor)
/** A bucket's figures on one line; operations as on the cards. */
function bucketFacts(b: NonNullable<typeof r2.value>['buckets'][number]) {
  const ops = (label: string, n: number) => {
    const [value, unit] = count(n)
    // Non-breaking, so a wrap falls between the facts, not inside one.
    return `${label}\u00A0${value}${unit ? `\u00A0${unit}` : ''}`
  }
  return [
    b.bytes !== null && storageSize(b.bytes),
    b.objects !== null && `${formatCount(b.objects)}个对象`,
    ops('Class\u00A0A', b.class_a),
    ops('Class\u00A0B', b.class_b),
  ]
    .filter(Boolean)
    .join(' · ')
}
const cycleLabel = computed(() => {
  const c = cost.value
  if (!c) return ''
  return anchored.value
    ? `本期（${cyclePeriod.value}）`
    : `本期（${c.start.slice(0, 7).replace('-', '年')}月）`
})
const costNote = computed(() => {
  const c = cost.value
  if (!c) return ''
  return `费用按R2标准存储的价格，算到${c.days}天。${anchored.value ? '' : '未设置计费周期起始日，暂按自然月计算，实际账单以30天为一期，请在「提醒阈值」中设置。'}`
})
/** What each billed figure shows: the number used, its free tier, its cost. */
const cards = computed(() => {
  const c = cost.value
  if (!c) return []
  const counted = (label: string, f: typeof c.class_a) => {
    const [value, unit] = count(f.used)
    return {
      label,
      value,
      unit,
      note: `免费 ${tenThousands(f.free)}\n已用 ${share(f.used, f.free)}`,
      usd: f.usd,
    }
  }
  return [
    counted('Class A操作', c.class_a),
    counted('Class B操作', c.class_b),
    {
      label: '存储',
      value: gbValue(c.storage.used),
      unit: 'GB·月',
      note: `免费 ${gbMonths(c.storage.free)}\n已用 ${share(c.storage.used, c.storage.free)}`,
      usd: c.storage.usd,
    },
  ]
})

// The range chosen stays with the page of history.
const range = useEntryState<HistoryRange>('storage-range', '30')
const trends = computed(() =>
  storageTrends(
    historyIn(report.value?.history ?? [], range.value),
    !!r2.value,
  ),
)
/** The day one chart inspects, shown on all of them. */
const selected = shallowRef<string>()
function release(event: PointerEvent) {
  if (!(event.target instanceof Element) || !event.target.closest('.plot'))
    selected.value = undefined
}

const ALERTS: Record<
  keyof StorageAlerts,
  {
    label: string
    format: (value: number) => string
    min: number
    max: number
    whole: boolean
    r2: boolean
  }
> = {
  cost_usd: {
    label: '本期R2费用超过',
    format: (v) => `$${v}`,
    min: 0.01,
    max: 10_000,
    whole: false,
    r2: true,
  },
  ops_percent: {
    label: 'R2操作次数超过免费额度的',
    format: (v) => `${v}%`,
    min: 1,
    max: 100,
    whole: true,
    r2: true,
  },
  free_disk_gb: {
    label: '可用磁盘低于',
    format: (v) => `${v} GB`,
    min: 1,
    max: 100_000,
    whole: false,
    r2: false,
  },
  db_gb: {
    label: '数据库文件超过',
    format: (v) => `${v} GB`,
    min: 1,
    max: 100_000,
    whole: false,
    r2: false,
  },
}
const alertRows = computed(() =>
  (Object.keys(ALERTS) as (keyof StorageAlerts)[]).filter(
    (name) => !ALERTS[name].r2 || r2.value,
  ),
)
/** The cycle's first day is edited in the same sheet as the thresholds. */
type Editing = keyof StorageAlerts | 'anchor'
const alertNote = computed(
  () =>
    `越过阈值和回落时，Bot各发一条消息。${r2.value ? '计费周期起始日是Cloudflare账单上某一期开始的日期，之后每30天一期；R2的费用、次数和提醒都按期计算。' : ''}`,
)
const editing = shallowRef<Editing>()
const anchor = computed(() => report.value?.billing.anchor ?? null)
const sheetTitle = computed(() =>
  editing.value === 'anchor'
    ? '计费周期起始日'
    : editing.value
      ? ALERTS[editing.value].label
      : '',
)
const sheetValue = computed(() => {
  const name = editing.value
  if (!name || !report.value) return ''
  return name === 'anchor'
    ? (anchor.value ?? '')
    : String(report.value.alerts[name])
})
const isWhole = computed(
  () =>
    !!editing.value &&
    editing.value !== 'anchor' &&
    ALERTS[editing.value].whole,
)
const isDecimal = computed(
  () =>
    !!editing.value &&
    editing.value !== 'anchor' &&
    !ALERTS[editing.value].whole,
)
const busy = shallowRef(false)
const editError = shallowRef('')
function edit(name: Editing) {
  editError.value = ''
  editing.value = name
}
const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/
/** A real date from 2022, when R2 began; the server checks the same. */
function validDay(text: string) {
  return (
    DAY_FORMAT.test(text) &&
    new Date(`${text}T00:00:00Z`).toISOString().startsWith(text) &&
    text >= '2022-01-01'
  )
}
async function saveAnchor(text: string) {
  // Empty clears it.
  editError.value = ''
  if (text && !validDay(text)) {
    editError.value = '日期，如2026-11-21，2022年起'
    return
  }
  busy.value = true
  try {
    await call(client.storage.billing.$put({ json: { anchor: text || null } }))
    // The cycle, the bill and the figures per bucket all change with it.
    await fetchReport()
    editing.value = undefined
  } catch (e) {
    editError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function save(text: string) {
  const name = editing.value
  if (!name || busy.value || !report.value) return
  if (name === 'anchor') return saveAnchor(text)
  const { min, max, whole } = ALERTS[name]
  const value = Number(text)
  if (
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (whole && !Number.isInteger(value))
  ) {
    editError.value = `${whole ? '整数' : '数值'}，${min}到${formatCount(max)}`
    return
  }
  busy.value = true
  try {
    const alerts = await call(
      client.storage.alerts.$put({ json: { [name]: value } }),
    )
    report.value = { ...report.value, alerts }
    editing.value = undefined
  } catch (e) {
    editError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
// Not read: read again when it may work now.
useRetry(
  () => !!error.value && !loading.value,
  () => load(),
)
/** A line of a section: a name with its hint, and its figure. */
const FACT =
  'hairline-between flex min-h-12 items-center gap-3 px-inset py-2.75 text-16 [--hairline-start:var(--inset)]'
// The R2 cards: the figure is the emphasis, its label small and muted.
// Two columns on a phone with the last card across both, three from `sm`.
const GRID = 'grid grid-cols-2 gap-3 mt-3 sm:grid-cols-3'
const STAT = 'card card-surface flex flex-col gap-1 px-inset py-3.5'
const LABEL = 'text-subtle text-13 whitespace-pre-line'
const BIG =
  'whitespace-nowrap text-28 font-semibold leading-[1.15] tabular-nums'
const UNIT = 'ml-1 whitespace-nowrap text-subtle font-normal text-15'
const ROW =
  'hairline-between flex flex-col gap-0.5 px-inset py-2.75 [--hairline-start:var(--inset)]'
const NAME = 'min-w-0 flex-1 wrap-anywhere'
const NAME_TOTAL = `${NAME} font-semibold text-text text-15`
const VALUE = 'shrink-0 text-subtle tabular-nums text-right text-15'
const VALUE_TOTAL =
  'shrink-0 font-semibold text-text tabular-nums text-right text-15'
const HINT = 'block text-subtle text-13'
const MONO = 'font-[ui-monospace,SFMono-Regular,Menlo,monospace] text-14'
</script>

<template>
  <div @pointerdown="release">
    <LoadError v-if="error" :error="error" @retry="load()" />
    <template v-if="!report && loading">
      <SkeletonRows title :rows="3" hint label="正在读取存储用量" />
      <SkeletonRows title :rows="3" />
    </template>
    <template v-if="report && local">
      <ListSection v-if="r2 || remote" title="R2" plain>
        <!-- The cycle sits on the heading's line, lighter and smaller. -->
        <template v-if="cost" #title-note
          ><span class="font-normal ml-2 text-13">{{
            cycleLabel
          }}</span></template
        >
        <template v-if="r2" #footnote
          >Cloudflare分析数据，<TimeText :at="r2.fetched_at" />读取。{{
            costNote
          }}</template
        >
        <!-- The bill and the figures it is made of: each figure is a card,
             the number first. -->
        <template v-if="cost">
          <div :class="STAT">
            <span :class="LABEL">本期费用</span>
            <span :class="BIG">{{ usd(cost.usd) }}</span>
          </div>
          <div :class="GRID">
            <div
              v-for="card in cards"
              :key="card.label"
              :class="STAT"
              class="last:odd:max-sm:col-span-2"
            >
              <span class="flex gap-2 items-baseline justify-between">
                <span :class="LABEL">{{ card.label }}</span>
                <span class="font-semibold shrink-0 tabular-nums text-15">{{
                  usd(card.usd)
                }}</span>
              </span>
              <span :class="BIG"
                >{{ card.value
                }}<small :class="UNIT">{{ card.unit }}</small></span
              >
              <span :class="LABEL">{{ card.note }}</span>
            </div>
          </div>
        </template>
        <div
          v-if="(remote && thumbnails) || r2?.buckets.length"
          class="card card-surface overflow-hidden"
          :class="{ 'mt-3': cost }"
        >
          <div v-if="remote && thumbnails" :class="ROW" class="bucket-row">
            <span :class="NAME_TOTAL">缩略图</span>
            <span :class="LABEL"
              >{{ formatCount(thumbnails.count) }}个 ·
              {{ storageSize(thumbnails.bytes) }}</span
            >
          </div>
          <div
            v-for="bucket in r2?.buckets ?? []"
            :key="bucket.name"
            :class="ROW"
            class="bucket-row"
          >
            <span :class="NAME_TOTAL">{{ bucket.name }}</span>
            <span :class="LABEL">{{ bucketFacts(bucket) }}</span>
          </div>
        </div>
        <div v-if="r2" class="card mt-3 card-surface overflow-hidden">
          <ListButton label="刷新" :disabled="loading" @select="load(true)" />
        </div>
      </ListSection>

      <ListSection title="本机">
        <div :class="FACT">
          <span :class="NAME"
            >可用磁盘<small :class="HINT"
              >共{{ storageSize(local.disk.total_bytes) }}</small
            ></span
          >
          <span :class="VALUE">{{ storageSize(local.disk.free_bytes) }}</span>
        </div>
        <div :class="FACT">
          <span :class="NAME"
            >数据库文件<small :class="HINT"
              >空闲页{{ formatCount(local.database.freelist_pages) }}（{{
                storageSize(
                  local.database.freelist_pages * local.database.page_size,
                )
              }}）· WAL {{ storageSize(local.database.wal_bytes) }}</small
            ></span
          >
          <span :class="VALUE">{{ storageSize(local.database.bytes) }}</span>
        </div>
        <!-- With R2 the thumbnails are written to the bucket, so they are
             listed there; here only when the media stays on this machine. -->
        <div v-if="thumbnails && !remote" :class="FACT">
          <span :class="NAME"
            >缩略图<small :class="HINT"
              >{{ formatCount(thumbnails.local_count) }}个</small
            ></span
          >
          <span :class="VALUE">{{ storageSize(thumbnails.local_bytes) }}</span>
        </div>
        <div v-if="composition" :class="FACT">
          <span :class="NAME"
            >媒体目录<small :class="HINT"
              >{{ formatCount(composition.media.files) }}个文件，<TimeText
                :at="composition.computed_at"
              />统计</small
            ></span
          >
          <span :class="VALUE">{{ storageSize(composition.media.bytes) }}</span>
        </div>
        <div :class="FACT">
          <span :class="NAME"
            >部署前的数据库备份<small :class="HINT"
              >{{ local.deploy_backups.files }}个文件</small
            ></span
          >
          <span :class="VALUE">{{
            storageSize(local.deploy_backups.bytes)
          }}</span>
        </div>
        <ListButton
          label="按占用空间排列收藏"
          chevron
          :to="{ name: 'collections', query: { sort: 'storage' } }"
        />
      </ListSection>

      <ListSection v-if="composition" title="数据库">
        <template #footnote
          >统计于<TimeText :at="composition.computed_at" />，用时{{
            duration(composition.seconds * 1000, true)
          }}。</template
        >
        <div v-for="item in composition.items" :key="item.name" :class="FACT">
          <span :class="NAME"
            ><code :class="MONO">{{ item.name }}</code
            ><small :class="HINT">{{
              item.type === 'index' ? `索引 · ${item.table}` : '表'
            }}</small></span
          >
          <span :class="VALUE"
            >{{ storageSize(item.bytes) }}
            <small class="block text-13">{{
              share(item.bytes, composition.total_bytes)
            }}</small></span
          >
        </div>
        <div v-if="composition.rest.count" :class="FACT">
          <span :class="NAME">其余{{ composition.rest.count }}个</span>
          <span :class="VALUE">{{ storageSize(composition.rest.bytes) }}</span>
        </div>
        <div :class="FACT">
          <span :class="NAME_TOTAL">合计</span>
          <span :class="VALUE_TOTAL">{{
            storageSize(composition.total_bytes)
          }}</span>
        </div>
        <ListButton
          :label="counting ? '统计中…' : '重新统计'"
          :disabled="counting || requesting"
          @select="recompute"
        />
      </ListSection>

      <ListSection v-if="trends.length" title="趋势" plain>
        <div
          class="segments mb-3 p-0.5 rounded-2.25 bg-fill flex gap-0.5"
          role="radiogroup"
          aria-label="时间范围"
        >
          <label
            v-for="option in HISTORY_RANGES"
            :key="option.value"
            class="flex-1 cursor-pointer relative"
            ><input
              v-model="range"
              class="peer m-0 size-px [clip-path:inset(50%)] absolute overflow-hidden"
              type="radio"
              :value="option.value"
            /><span
              class="px-2 py-1.5 text-center rounded-1.75 block whitespace-nowrap text-13 peer-checked:(font-semibold bg-card shadow-[0_0.0625rem_0.125rem_rgba(0,0,0,0.12)]) peer-focus-visible:(outline-2 outline-link outline-offset-1 outline-solid)"
              >{{ option.label }}</span
            ></label
          >
        </div>
        <div
          class="gap-3 grid grid-cols-[repeat(auto-fill,minmax(min(100%,18.75rem),1fr))]"
        >
          <TrendChart
            v-for="trend in trends"
            :key="trend.key"
            :trend="trend"
            :selected-id="selected"
            @inspect="(id: string | undefined) => (selected = id)"
          />
        </div>
      </ListSection>

      <ListSection title="提醒阈值" :footnote="alertNote">
        <ListButton
          v-if="r2"
          label="计费周期起始日"
          :trailing="anchor ?? '未设置'"
          chevron
          @select="edit('anchor')"
        />
        <ListButton
          v-for="name in alertRows"
          :key="name"
          :label="ALERTS[name].label"
          :trailing="ALERTS[name].format(report.alerts[name])"
          chevron
          @select="edit(name)"
        />
      </ListSection>
    </template>
    <FolderNameSheet
      :open="!!editing"
      :title="sheetTitle"
      confirm-label="保存"
      :name="sheetValue"
      :placeholder="editing === 'anchor' ? '2026-11-21' : ''"
      :label="editing === 'anchor' ? '起始日' : '阈值'"
      :maxlength="editing === 'anchor' ? 10 : 8"
      :optional="editing === 'anchor'"
      :numeric="isWhole"
      :decimal="isDecimal"
      :busy="busy"
      :error="editError"
      @submit="save"
      @cancel="editing = undefined"
    />
  </div>
</template>
