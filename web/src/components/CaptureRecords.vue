<script setup vapor lang="ts">
import {
  computed,
  onActivated,
  onDeactivated,
  onUnmounted,
  shallowRef,
  watch,
} from 'vue'
import { call, client, errorText, type CaptureRecord } from '../api'
import { appHref } from '../app-path'
import { defaultOptions, optionsBody, type Options } from '../capture-options'
import {
  extractHandles,
  extractLinks,
  groupNamesDay,
  groupRecords,
  handleLinks,
  recordCounts,
  recordProgress,
  recordStatus,
  recordTitle,
  titleLang,
  type Tone,
} from '../captures'
import { useRetry } from '../composables/useRetry'
import { useEntryPages } from '../entry-state'
import { haptic } from '../haptics'
import {
  isPlatformId,
  platform,
  PLATFORMS,
  type PlatformId,
} from '../platforms'
import { can, initiatorName } from '../user'
import CaptureOptions from './CaptureOptions.vue'
import InfiniteLoader from './ui/InfiniteLoader.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import RefreshButton from './ui/RefreshButton.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'
const TONES: Record<Tone, string> = {
  active: 'text-link',
  ok: 'text-subtle',
  warn: 'text-text',
  failed: 'text-destructive',
}
const emit = defineEmits<{
  /** A capture finished, so saved content changed. */
  saved: []
}>()
// One's own records; the admin may switch to the whole site's, each with
// who started it (Q140, Q147).
const SCOPES = [
  { value: 'mine', label: '我的' },
  { value: 'all', label: '全站' },
]
const scope = shallowRef('mine')
const scoped = () => (scope.value === 'all' ? { scope: 'all' } : {})
const items = shallowRef<CaptureRecord[]>([])
const next = shallowRef('')
const loading = shallowRef(true)
const loaded = shallowRef(false)
const error = shallowRef('')
const text = shallowRef('')
const options = shallowRef<Options>(defaultOptions())
const submitting = shallowRef(false)
const notice = shallowRef<{ text: string; failed?: boolean }>()
// A bare handle (`@name`, or a name alone on its line) could be any
// platform's: the user says which, and it becomes that platform's link.
// The choice is remembered on this device.
const HANDLE_PLATFORM = 'midden.handlePlatform'
const PLATFORM_OPTIONS = PLATFORMS.map((p) => ({ value: p.id, label: p.name }))
const stored = localStorage.getItem(HANDLE_PLATFORM) ?? ''
const handlePlatform = shallowRef<PlatformId>(
  isPlatformId(stored) ? stored : 'x',
)
function choosePlatform(id: string) {
  if (!isPlatformId(id)) return
  handlePlatform.value = id
  localStorage.setItem(HANDLE_PLATFORM, id)
}
const handles = computed(() => extractHandles(text.value))
const handled = computed(() =>
  handleLinks(handles.value, (h) =>
    platform(handlePlatform.value)?.handleURL(h),
  ),
)
const links = computed(() => [
  ...new Set([...extractLinks(text.value), ...handled.value.links]),
])
const groups = computed(() => groupRecords(items.value))

let visible = true
let timer: ReturnType<typeof setTimeout> | undefined
// Only the newest refresh may write: one still in flight when the page is left
// or reloaded must not put older rows back.
let run = 0
/** Records beyond the first page that are followed one by one. */
const followed = 5
function settle(before: CaptureRecord[], after: CaptureRecord[]) {
  const running = new Set(before.filter((r) => !r.done).map((r) => r.id))
  if (after.some((r) => r.done && running.has(r.id))) emit('saved')
}
function schedule() {
  clearTimeout(timer)
  if (visible && items.value.some((r) => !r.done))
    timer = setTimeout(refresh, 2500)
}
/** Reload the first page in place, keeping older pages already listed. */
async function refresh() {
  const current = ++run
  try {
    const page = await call(client.captures.$get({ query: scoped() }))
    const fresh = new Map(page.items.map((r) => [r.id, r]))
    const older = items.value.filter((r) => !fresh.has(r.id))
    const updates = await Promise.all(
      older
        .filter((r) => !r.done)
        .slice(0, followed)
        .map((r) => call(client.captures[':id'].$get({ param: { id: r.id } }))),
    )
    if (current !== run) return
    for (const r of updates) fresh.set(r.id, r)
    const merged = [...page.items, ...older.map((r) => fresh.get(r.id) ?? r)]
    settle(items.value, merged)
    // The first page alone knows its cursor; keep the one further pages set.
    if (!older.length) next.value = page.next_cursor || ''
    items.value = merged
    error.value = ''
    loaded.value = true
  } catch (e) {
    if (current !== run) return
    if (!loaded.value) error.value = errorText(e)
  } finally {
    if (current === run) {
      loading.value = false
      schedule()
    }
  }
}
/** Refresh: the same as the timer does, with the button turning meanwhile. */
const refreshing = shallowRef(false)
// Not read (offline, the server away): read again when it may work now.
useRetry(() => !!error.value && !loading.value, refresh)
async function refreshNow() {
  refreshing.value = true
  try {
    await refresh()
  } finally {
    refreshing.value = false
  }
}
async function more() {
  if (loading.value || !next.value) return
  const current = ++run
  loading.value = true
  try {
    const page = await call(
      client.captures.$get({ query: { ...scoped(), cursor: next.value } }),
    )
    if (current !== run) return
    const known = new Set(items.value.map((r) => r.id))
    items.value = [
      ...items.value,
      ...page.items.filter((r) => !known.has(r.id)),
    ]
    next.value = page.next_cursor || ''
    error.value = ''
  } catch (e) {
    if (current === run) error.value = errorText(e)
  } finally {
    if (current === run) {
      loading.value = false
      schedule()
    }
  }
}
// As many records again on a page of history come back to.
useEntryPages('records', {
  count: () => items.value.length,
  loading: () => loading.value,
  next: () => !!next.value && !error.value,
  more,
})
watch(scope, () => {
  ++run
  items.value = []
  next.value = ''
  loaded.value = false
  loading.value = true
  void refresh()
})
// Records also come from the bot; reload whenever the page reappears.
onActivated(() => {
  visible = true
  void refresh()
})
onDeactivated(() => {
  visible = false
  ++run
  clearTimeout(timer)
})
onUnmounted(() => {
  visible = false
  ++run
  clearTimeout(timer)
})

async function submit() {
  const targets = links.value
  if (!targets.length || submitting.value) return
  submitting.value = true
  notice.value = undefined
  const failed: string[] = []
  let reason = ''
  for (const url of targets) {
    try {
      await call(
        client.captures.$post(
          { json: { url, options: optionsBody(options.value) } },
          { headers: { 'Idempotency-Key': crypto.randomUUID() } },
        ),
      )
    } catch (e) {
      failed.push(url)
      reason ||= errorText(e)
    }
  }
  // What could not be submitted stays in the box to correct or send again.
  text.value = failed.join('\n')
  const sent = targets.length - failed.length
  notice.value = failed.length
    ? {
        text: `${sent ? `已提交${sent}条，` : ''}${failed.length}条未提交：${reason}`,
        failed: true,
      }
    : { text: `已提交${sent}条。` }
  if (visible) haptic(failed.length ? 'error' : 'success')
  submitting.value = false
  await refresh()
}
</script>

<template>
  <ListSection title="链接或用户名">
    <form class="m-0" @submit.prevent="submit">
      <!-- No label above it: the section's title and the placeholder say
           what goes in; the name is for assistive technology. -->
      <textarea
        v-model="text"
        class="row-field resize-y break-all"
        aria-label="链接或用户名"
        rows="3"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        placeholder="粘贴链接或 @用户名，可多条"
        @keydown.enter.meta.prevent="submit"
        @keydown.enter.ctrl.prevent="submit"
      />
      <div
        v-if="handles.length"
        class="handles px-inset pb-3 pt-2 flex flex-wrap gap-x-3 gap-y-2 items-center"
      >
        <span class="text-subtle text-14">{{
          handles.length > 1 ? `${handles.length}个用户名是` : '用户名是'
        }}</span>
        <SegmentedControl
          :model-value="handlePlatform"
          class="flex-1 max-w-72 min-w-56"
          label="用户名所属平台"
          :options="PLATFORM_OPTIONS"
          @update:model-value="choosePlatform"
        />
        <p
          v-if="handled.invalid.length"
          class="text-destructive leading-[1.5] m-0 basis-full text-13"
          role="status"
        >
          不是{{ platform(handlePlatform)?.name }}的用户名，将会忽略：{{
            handled.invalid.join('、')
          }}
        </p>
      </div>
      <CaptureOptions v-model="options" collapsible />
      <p
        v-if="notice"
        class="leading-[1.5] m-0 px-inset pb-3 pt-0 text-14"
        :class="notice.failed ? 'text-destructive' : 'text-subtle'"
        :role="notice.failed ? 'alert' : 'status'"
      >
        {{ notice.text }}
      </p>
      <button
        type="submit"
        class="text-link px-inset py-2.75 text-center min-h-12 w-full block shadow-[inset_0_1px_0_var(--separator)] text-16 disabled:text-subtle not-disabled:active:bg-fill"
        :disabled="submitting || !links.length"
      >
        {{
          submitting
            ? '正在提交…'
            : links.length > 1
              ? `采集${links.length}条`
              : '采集'
        }}
      </button>
    </form>
  </ListSection>
  <!-- Refresh where the library's toolbar has it, there from the first paint. -->
  <div
    class="toolbar mx-gutter mb-2 flex gap-3 items-center justify-end -mt-2.5"
  >
    <SegmentedControl
      v-if="can.admin"
      v-model="scope"
      class="scope mr-auto w-40"
      label="采集记录的范围"
      :options="SCOPES"
    />
    <RefreshButton
      :busy="refreshing || (loading && !loaded)"
      @refresh="refreshNow"
    />
  </div>
  <ListSection v-if="error && !items.length">
    <p class="leading-[1.5] m-0 px-inset py-3.5 text-15" role="alert">
      {{ error }}
    </p>
    <ListButton label="重试" @select="refresh" />
  </ListSection>
  <ListSection v-for="group in groups" :key="group.label" :title="group.label">
    <a
      v-for="r in group.items"
      :key="r.id"
      class="record text-inherit px-inset py-2.5 hairline-between pressable flex gap-2.5 min-h-14 w-full [--hairline-start:var(--inset)] items-center relative"
      :href="appHref(`/captures/${r.id}`)"
    >
      <span class="flex flex-1 flex-col gap-0.5 min-w-0">
        <span class="title truncate text-15" :lang="titleLang(r)">{{
          recordTitle(r)
        }}</span>
        <span class="meta text-subtle leading-[1.4] text-13">
          <TimeText
            :at="r.created_at"
            seconds
            :form="groupNamesDay(group.label) ? 'clock' : 'short'"
          /><template v-if="'by' in r">
            ·
            <span class="by">{{ initiatorName(r.by ?? null) }}</span></template
          ><template v-if="recordCounts(r)"> · {{ recordCounts(r) }}</template>
        </span>
        <span
          v-if="r.error"
          class="meta text-destructive leading-[1.4] text-13"
          >{{ r.error }}</span
        >
        <progress
          v-if="!r.done"
          class="mt-1.25 appearance-none border-0 rounded-0.5 bg-fill h-1 w-full [accent-color:var(--link)] overflow-hidden [&::-moz-progress-bar]:bg-link [&::-webkit-progress-bar]:bg-fill [&::-webkit-progress-value]:(bg-link [transition:width_300ms_ease])"
          :value="recordProgress(r)"
          max="1"
          :aria-label="`${recordTitle(r)} 进度`"
        />
      </span>
      <span
        class="state flex-shrink-0 text-13"
        :class="TONES[recordStatus(r).tone]"
        >{{ recordStatus(r).label }}</span
      >
      <span
        class="text-subtle leading-none opacity-55 flex-shrink-0 text-22"
        aria-hidden="true"
        >›</span
      >
    </a>
  </ListSection>
  <!-- The first read holds the records' place; reading more is
       InfiniteLoader's, and an empty list once read says nothing. -->
  <SkeletonRows
    v-if="!loaded && loading && !error"
    title
    :rows="4"
    hint
    label="正在读取采集记录"
  />
  <InfiniteLoader
    v-if="next && items.length"
    :loading="loading"
    :error="error"
    @more="more"
  />
</template>
