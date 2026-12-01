<script setup vapor lang="ts">
import {
  computed,
  onActivated,
  onDeactivated,
  onUnmounted,
  shallowRef,
} from 'vue'
import { call, client, errorText, type CaptureRecord } from '../api'
import { appHref } from '../app-path'
import { defaultOptions, optionsBody, type Options } from '../capture-options'
import {
  extractLinks,
  groupNamesDay,
  groupRecords,
  recordCounts,
  recordProgress,
  recordStatus,
  recordTitle,
  titleLang,
} from '../captures'
import { useRetry } from '../composables/useRetry'
import { useEntryPages } from '../entry-state'
import { haptic } from '../haptics'
import CaptureOptions from './CaptureOptions.vue'
import InfiniteLoader from './ui/InfiniteLoader.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import RefreshButton from './ui/RefreshButton.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'
const emit = defineEmits<{
  /** A capture finished, so saved content changed. */
  saved: []
}>()
const items = shallowRef<CaptureRecord[]>([])
const next = shallowRef('')
const loading = shallowRef(true)
const loaded = shallowRef(false)
const error = shallowRef('')
const text = shallowRef('')
const options = shallowRef<Options>(defaultOptions())
const submitting = shallowRef(false)
const notice = shallowRef<{ text: string; failed?: boolean }>()
const links = computed(() => extractLinks(text.value))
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
    const page = await call(client.captures.$get({ query: {} }))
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
      client.captures.$get({ query: { cursor: next.value } }),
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
  <ListSection title="采集链接">
    <form class="form" @submit.prevent="submit">
      <!-- No label above it: the section's title and the placeholder say
           what goes in; the name is for assistive technology. -->
      <textarea
        v-model="text"
        class="links"
        aria-label="链接"
        rows="3"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        placeholder="粘贴链接，可多条"
        @keydown.enter.meta.prevent="submit"
        @keydown.enter.ctrl.prevent="submit"
      />
      <CaptureOptions v-model="options" collapsible />
      <p
        v-if="notice"
        class="notice"
        :class="{ failed: notice.failed }"
        :role="notice.failed ? 'alert' : 'status'"
      >
        {{ notice.text }}
      </p>
      <button
        type="submit"
        class="submit"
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
  <div class="toolbar">
    <RefreshButton
      :busy="refreshing || (loading && !loaded)"
      @refresh="refreshNow"
    />
  </div>
  <ListSection v-if="error && !items.length">
    <p class="banner" role="alert">{{ error }}</p>
    <ListButton label="重试" @select="refresh" />
  </ListSection>
  <ListSection v-for="group in groups" :key="group.label" :title="group.label">
    <a
      v-for="r in group.items"
      :key="r.id"
      class="record"
      :href="appHref(`/captures/${r.id}`)"
    >
      <span class="main">
        <span class="title" :lang="titleLang(r)">{{ recordTitle(r) }}</span>
        <span class="meta">
          <TimeText
            :at="r.created_at"
            seconds
            :form="groupNamesDay(group.label) ? 'clock' : 'short'"
          /><template v-if="recordCounts(r)"> · {{ recordCounts(r) }}</template>
        </span>
        <span v-if="r.error" class="meta reason">{{ r.error }}</span>
        <progress
          v-if="!r.done"
          class="bar"
          :value="recordProgress(r)"
          max="1"
          :aria-label="`${recordTitle(r)} 进度`"
        />
      </span>
      <span class="state" :class="recordStatus(r).tone">{{
        recordStatus(r).label
      }}</span>
      <span class="chevron" aria-hidden="true">›</span>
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

<style scoped>
/* As the library's toolbar (CollectionView's .layout-bar). */
.toolbar {
  display: flex;
  justify-content: flex-end;
  margin: -10px var(--gutter) 8px;
}
.form {
  margin: 0;
}
/* The field is a row of the group, as Capture Options below it: no box of
   its own, its text where the rows' and the title's start. */
.links {
  display: block;
  width: 100%;
  min-height: 96px;
  margin: 0;
  padding: 12px var(--inset);
  border: 0;
  border-radius: 0;
  background: none;
  color: var(--text);
  line-height: 1.55;
  font-size: 15px;
  resize: vertical;
  word-break: break-all;
}
.links::placeholder {
  color: var(--subtle);
}
/* Ringed inside and as round as the group, as its rows (ListSection): the
   group clips what goes past its edge. */
.links:focus-visible {
  outline-offset: -2px;
  border-radius: var(--radius);
}
.notice {
  margin: 0;
  padding: 0 var(--inset) 12px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--subtle);
}
.notice.failed {
  color: var(--destructive);
}
.submit {
  display: block;
  width: 100%;
  min-height: 48px;
  padding: 11px var(--inset);
  font-size: 16px;
  text-align: center;
  color: var(--link);
  box-shadow: inset 0 1px 0 var(--separator);
}
.submit:disabled {
  color: var(--subtle);
}
.submit:active:not(:disabled),
.record:active {
  background: var(--fill);
}
.banner {
  margin: 0;
  padding: 14px var(--inset);
  font-size: 15px;
  line-height: 1.5;
}
.record {
  color: inherit;
  text-decoration: none;
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 56px;
  padding: 10px var(--inset);
}
.record + .record::before {
  content: '';
  position: absolute;
  inset: 0 0 auto var(--inset);
  height: 1px;
  background: var(--separator);
}
.main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.title {
  overflow: hidden;
  font-size: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta {
  font-size: 13px;
  line-height: 1.4;
  color: var(--subtle);
}
.meta.reason {
  color: var(--destructive);
}
.bar {
  width: 100%;
  height: 4px;
  margin-top: 5px;
  border: 0;
  border-radius: 2px;
  background: var(--fill);
  accent-color: var(--link);
  appearance: none;
  overflow: hidden;
}
.bar::-webkit-progress-bar {
  background: var(--fill);
}
.bar::-webkit-progress-value {
  background: var(--link);
  transition: width 300ms ease;
}
.bar::-moz-progress-bar {
  background: var(--link);
}
.state {
  flex-shrink: 0;
  font-size: 13px;
  color: var(--subtle);
}
.state.active {
  color: var(--link);
}
.state.warn {
  color: var(--text);
}
.state.failed {
  color: var(--destructive);
}
.chevron {
  flex-shrink: 0;
  font-size: 22px;
  line-height: 1;
  color: var(--subtle);
  opacity: 0.55;
}
</style>
