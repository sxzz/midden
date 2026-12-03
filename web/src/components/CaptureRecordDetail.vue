<script setup vapor lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  onUnmounted,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import {
  APIError,
  call,
  client,
  errorText,
  type CaptureMedia,
  type CaptureMember,
  type CaptureRecordDetail,
} from '../api'
import { optionsSummary } from '../capture-options'
import {
  accountTitle,
  canContinue,
  mediaLabel,
  mediaStates,
  memberTitle,
  profileHandle,
  profilePartText,
  recordAdditions,
  recordCounts,
  recordProgress,
  recordSkips,
  recordStatus,
  recordTitle,
  retryParts,
  stateStatus,
  titleLang,
  type Tone,
} from '../captures'
import { useRetry } from '../composables/useRetry'
import { useRowOpen } from '../composables/useRowOpen'
import { toast, toastFailure } from '../composables/useToast'
import { useEntryPages, useEntryState } from '../entry-state'
import { relationsText } from '../follows'
import { unavailableReason } from '../presentation'
import AppLink from './ui/AppLink.vue'
import InfiniteLoader from './ui/InfiniteLoader.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import LoadError from './ui/LoadError.vue'
import SkeletonBox from './ui/SkeletonBox.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'
// Only a running and a failed state are coloured; the rest stay subtle.
const TONES: Record<Tone, string> = {
  active: 'text-link',
  ok: 'text-subtle',
  warn: 'text-subtle',
  failed: 'text-destructive',
}
const LINE =
  'line relative m-0 flex min-h-11 items-center gap-3 px-inset py-2.5 text-15'
const MEMBER = 'member relative m-0 flex min-h-11 items-center gap-3 text-15'
const LINE_TEXT = 'line-text min-w-0 flex-1 break-all'
const TRAILING = 'line-trailing flex-shrink-0 text-13'
const HINT = 'hint block break-normal text-13 text-subtle'
const RETRY =
  'member-retry min-h-11 flex-shrink-0 pl-1 pr-inset text-15 text-link disabled:text-subtle not-disabled:pressable'
const props = defineProps<{ id: string }>()
const emit = defineEmits<{
  /** A capture finished, so saved content changed. */
  saved: []
}>()
const router = useRouter()
const record = shallowRef<CaptureRecordDetail>()
const error = shallowRef('')
const busy = shallowRef(false)
const members = shallowRef<CaptureMember[]>([])
const membersNext = shallowRef('')
const membersLoading = shallowRef(false)
const membersError = shallowRef('')
type MemberFilter = 'added' | 'updated' | 'problem' | 'skipped' | 'pending' | ''
/** A tab: members by state, or `profiles`, each profile part by part. */
type Filter = MemberFilter | 'profiles'
interface FilterOption {
  value: Filter
  label: string
  count: number
}
/**
 * Unset until the record loads, and while no tab has anything. The page of
 * history keeps the tab chosen.
 */
const filter = useEntryState<Filter | undefined>(
  `record-tab:${props.id}`,
  undefined,
)
/**
 * Only tabs with something in them are shown, so an empty one says nothing
 * at all. Accounts lists the profiles part by part, before the updated posts.
 * Running members are only under In Progress, shown while there are any; once
 * finished they move to the tab of their outcome. New and updated count
 * finished members only, like the record's counts. A record with members
 * from before new and updated were told apart lists them all instead.
 */
const filters = computed((): FilterOption[] => {
  const r = record.value
  if (!r) return []
  const m = r.members
  const profiles: FilterOption = {
    value: 'profiles',
    label: '账号',
    count: (r.profiles?.length ?? 0) + (r.more_profiles ?? 0),
  }
  if (!m) return profiles.count ? [profiles] : []
  const skips = recordSkips(r)
  const options: FilterOption[] =
    m.added !== undefined && m.updated !== undefined
      ? [
          {
            value: 'added',
            label: '新增记录',
            count: m.added,
          },
          profiles,
          {
            value: 'updated',
            label: '更新记录',
            count: m.updated,
          },
        ]
      : [
          {
            value: '',
            label: '全部',
            count:
              m.complete +
              m.partial +
              m.failed +
              m.pending +
              (r.update?.skipped ?? 0) +
              (m.known ?? 0),
          },
          profiles,
        ]
  options.push({
    value: 'problem',
    label: '异常记录',
    // With them the skipped items that need looking into, each with why.
    count: m.failed + m.partial + skips.problems,
  })
  options.push({ value: 'skipped', label: '跳过', count: skips.skipped })
  // Last, so the other tabs stay put when it goes away.
  options.push({ value: 'pending', label: '进行中', count: m.pending })
  return options.filter((option) => option.count)
})
/**
 * A lone tab has nothing to switch to, so it becomes the list's heading;
 * All alone just means the posts.
 */
const heading = computed(() => {
  const [only, other] = filters.value
  if (!only || other) return undefined
  return only.value ? only.label : '动态'
})
/** Pages loaded per tab, so going back to a tab shows it at once. */
const cache = new Map<MemberFilter, { items: CaptureMember[]; next: string }>()

const status = computed(() => record.value && recordStatus(record.value))
const counts = computed(() => (record.value ? recordCounts(record.value) : ''))
const additions = computed(() =>
  record.value ? recordAdditions(record.value) : '',
)
/** Every reason something is missing, the record's own failure first. */
const reasons = computed(() => {
  const r = record.value
  if (!r) return []
  const found = new Map<string, number>()
  const add = (reason: string | undefined, count = 1) => {
    const text = reason?.trim()
    if (text) found.set(text, (found.get(text) || 0) + count)
  }
  // Saying again what the source is known to be is no failure, nor is a
  // complete capture's note (a protected account's posts it may not see),
  // which its profile shows.
  if (!r.source_state && r.state !== 'complete') add(r.error)
  // A collection's reasons already count its members' media and warnings.
  if (r.members) for (const item of r.reasons) add(item.reason, item.count)
  else {
    for (const warning of r.warnings) add(warning)
    for (const m of r.media_items) if (m.state === 'failed') add(m.error)
  }
  return [...found].map(([text, count]) => ({ text, count }))
})
// For media the platform no longer serves, `error` is the platform's reason.
const mediaHint = (m: CaptureMedia) =>
  m.state === 'unavailable' ? unavailableReason(m.error) : m.error
const failedMedia = computed(
  () => record.value?.media_items.filter((m) => m.state !== 'ready') ?? [],
)
const showAllMedia = shallowRef(false)
const media = computed(() =>
  showAllMedia.value ? (record.value?.media_items ?? []) : failedMedia.value,
)

let visible = true
/** A running record's last read failed, so it is not followed meanwhile. */
let stalled = false
/**
 * Until when a retry's parts are followed, even while the record reads as
 * done: a part can finish before the record is read again, so nothing is
 * seen running, and only the next reads show its result.
 */
let followUntil = 0
/** How long a retry is followed when the record never reads as running. */
const FOLLOW_MS = 10_000
let timer: ReturnType<typeof setTimeout> | undefined
// Leaving, switching record or reloading retires the previous poll chain.
let run = 0
function retire() {
  ++run
  clearTimeout(timer)
}
async function load() {
  const current = ++run
  clearTimeout(timer)
  try {
    const before = record.value
    const result = await call(
      client.captures[':id'].$get({ param: { id: props.id } }),
    )
    if (current !== run) return
    record.value = result
    error.value = ''
    const settled = !!before && !before.done && result.done
    const progressed =
      !!before?.members && before.members.pending !== result.members?.pending
    // A retry is followed until the record has run and finished again.
    if (settled) followUntil = 0
    const following = Date.now() < followUntil
    if (settled) emit('saved')
    const options = filters.value
    // Open on the first tab; keep the one chosen while it still has posts.
    const kept = options.some((option) => option.value === filter.value)
    if (!kept) {
      filter.value = options[0]?.value
      members.value = []
      membersNext.value = ''
      // With no member tab open, retire a page still loading for the last one.
      if (filter.value === undefined || filter.value === 'profiles') {
        ++membersRun
        membersLoading.value = false
        membersError.value = ''
      }
    }
    // Members settle while the record runs; keep the list in step with them.
    if (
      result.members &&
      (!before || !kept || settled || progressed || following)
    ) {
      cache.clear()
      void loadMembers()
    }
    stalled = false
    if ((!result.done || following) && visible) timer = setTimeout(load, 2500)
  } catch (e) {
    if (current !== run) return
    // A running record stops being followed until read again.
    stalled = !!record.value && !record.value.done
    if (record.value) toast(errorText(e))
    else
      error.value =
        e instanceof APIError && e.status === 404
          ? '采集记录不存在。'
          : errorText(e)
  }
}
let membersRun = 0
async function loadMembers(more = false) {
  if (more && (membersLoading.value || !membersNext.value)) return
  const state = filter.value
  if (state === undefined || state === 'profiles') return
  const current = ++membersRun
  membersLoading.value = true
  membersError.value = ''
  try {
    const page = await call(
      client.captures[':id'].members.$get({
        param: { id: props.id },
        query: {
          ...(state ? { state } : {}),
          ...(more ? { cursor: membersNext.value } : {}),
        },
      }),
    )
    if (current !== membersRun) return
    members.value = more ? [...members.value, ...page.items] : page.items
    membersNext.value = page.next_cursor || ''
    cache.set(state, { items: members.value, next: membersNext.value })
  } catch (e) {
    if (current === membersRun) membersError.value = errorText(e)
  } finally {
    if (current === membersRun) membersLoading.value = false
  }
}
// As many members again on a page of history come back to.
useEntryPages(`members:${props.id}`, {
  count: () => members.value.length,
  loading: () => membersLoading.value,
  next: () => !!membersNext.value && !membersError.value,
  more: () => loadMembers(true),
})
function setFilter(value: Filter) {
  if (filter.value === value) return
  filter.value = value
  // Accounts come with the record: nothing to load.
  const cached =
    value === 'profiles' ? { items: [], next: '' } : cache.get(value)
  if (cached) {
    // Retires a page still loading for the tab left behind.
    ++membersRun
    membersLoading.value = false
    membersError.value = ''
    members.value = cached.items
    membersNext.value = cached.next
    return
  }
  members.value = []
  membersNext.value = ''
  void loadMembers()
}
const tablist = useTemplateRef<HTMLElement>('tablist')
const panelID = useId()
const tabID = (value: Filter) => `${panelID}-${value || 'all'}`
/**
 * Scroll the tabs, never the page, so the chosen one is in view:
 * `scrollIntoView` would also bring the page to them.
 */
async function revealTab() {
  // In Vapor a post-flush watcher can run before the tabs themselves have
  // updated: none may be marked selected yet, and a new one may be missing.
  await nextTick()
  const list = tablist.value
  if (!list || filter.value === undefined) return
  const tab = document.getElementById(tabID(filter.value))
  if (!tab) return
  const outer = list.getBoundingClientRect()
  const inner = tab.getBoundingClientRect()
  if (inner.left < outer.left) list.scrollLeft += inner.left - outer.left
  else if (inner.right > outer.right)
    list.scrollLeft += inner.right - outer.right
}
watch([filter, tablist, () => filters.value.length], revealTab)
/** Arrows, Home and End move between the tabs, choosing as they go. */
function tabKey(event: KeyboardEvent) {
  const options = filters.value
  const at = options.findIndex((option) => option.value === filter.value)
  const to = {
    ArrowLeft: (at + options.length - 1) % options.length,
    ArrowRight: (at + 1) % options.length,
    Home: 0,
    End: options.length - 1,
  }[event.key]
  if (to === undefined) return
  event.preventDefault()
  const { value } = options[to]!
  setFilter(value)
  // Focusing scrolls differently from one browser to the next (a tab barely
  // in view may stay there), so revealTab alone does the scrolling.
  document.getElementById(tabID(value))?.focus({ preventScroll: true })
}
watch(
  () => props.id,
  () => {
    record.value = undefined
    members.value = []
    membersNext.value = ''
    error.value = ''
    showAllMedia.value = false
    filter.value = undefined
    followUntil = 0
    cache.clear()
    membersError.value = ''
    ++membersRun
    void load()
  },
  { immediate: true },
)
onActivated(() => {
  if (visible) return
  visible = true
  void load()
})
onDeactivated(() => {
  visible = false
  retire()
})
onUnmounted(retire)

/** Open the record a new capture created, or the list when it is not there. */
async function follow(job: { id: string }) {
  try {
    const page = await call(client.captures.$get({ query: {} }))
    const created = page.items.find((r) => r.job_id === job.id)
    if (created && created.id !== props.id)
      return router.replace({ name: 'capture', params: { id: created.id } })
  } catch {
    // The list shows it either way.
  }
  return router.replace({ name: 'captures' })
}
async function retry() {
  if (busy.value) return
  busy.value = true
  try {
    const { record_id: id } = await call(
      client.captures[':id'].retry.$post(
        { param: { id: props.id } },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      ),
    )
    toast(record.value?.update ? '已开始更新' : '已重新提交。')
    await router.replace({ name: 'capture', params: { id } })
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
/**
 * Continue the listing like the bot's buttons. The pages fetched form a new
 * record, which is opened.
 */
async function page(op: 'more' | 'more1000' | 'page_retry') {
  if (busy.value) return
  busy.value = true
  try {
    const job = await call(
      client.captures[':id'].pages.$post(
        { param: { id: props.id }, json: { op } },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      ),
    )
    await follow(job)
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
/**
 * Fetch again inside this record what failed or is incomplete: all of it,
 * or the part `id` names (a member, a page, a list, a profile's posts).
 */
async function retryFailed(id?: string) {
  if (busy.value) return
  busy.value = true
  try {
    const { count } = await call(
      client.captures[':id']['retry-failed'].$post({
        param: { id: props.id },
        json: id ? { id } : {},
      }),
    )
    toast(count ? `正在重试${count}项。` : '没有可重试的项目。')
    if (count) followUntil = Date.now() + FOLLOW_MS
    cache.clear()
    await Promise.all([load(), loadMembers()])
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
/** The options the record ran with, as far as they apply to its target. */
const optionsText = computed(() => {
  const r = record.value
  if (!r?.options) return ''
  return optionsSummary(
    r.options,
    r.update
      ? { profiles: r.update.profiles > 0, posts: r.update.posts > 0 }
      : { profiles: r.kind === 'profile', posts: r.kind !== 'profile' },
  )
})
/**
 * Read on where the post cap stopped a profile, inside this record: one of
 * an update's profiles, or the record's own.
 */
async function continueTimeline(collectionId?: string) {
  if (busy.value) return
  busy.value = true
  try {
    if (collectionId)
      await call(
        client.updates[':id'].continue.$post({
          param: { id: props.id },
          json: { collection_id: collectionId },
        }),
      )
    else
      await call(
        client.captures[':id'].pages.$post({
          param: { id: props.id },
          json: { op: 'continue' },
        }),
      )
    await load()
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
/** Pause an update, or resume it from where it stopped. */
async function pause(paused: boolean) {
  if (busy.value) return
  busy.value = true
  try {
    const route = client.updates[':id'][paused ? 'pause' : 'resume']
    await call(route.$post({ param: { id: props.id } }))
    await load()
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
async function stop() {
  if (busy.value) return
  busy.value = true
  try {
    await call(client.captures[':id'].stop.$post({ param: { id: props.id } }))
    toast('已中止。')
    await load()
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
const retryLabel = computed(() => {
  if (record.value?.update) return '再次更新'
  return record.value?.state === 'failed' ? '重试' : '重新采集'
})
/** A collection's page, which a saved member or profile links to. */
const collectionPage = (id: string) => ({
  name: 'collection',
  params: { id },
})
/**
 * Where a member's line goes: the saved collection showing it (for a profile
 * saved by its handle, maybe the one its account is saved under), else a
 * profile's page on the platform. A profile list has its own retry only.
 */
function memberLink(m: CaptureMember) {
  if (m.list) return undefined
  if (m.library_id) return { to: collectionPage(m.library_id) }
  if (m.kind === 'profile' && m.url) return { href: m.url }
  return undefined
}
// A row with a page opens it from anywhere on it, yet its text (its title,
// a reason) selects, as in the list of posts.
const { press, open } = useRowOpen('a.row-link')
// Not read, or no longer followed: read again when it may work now.
useRetry(() => !!error.value || stalled, load)
</script>

<template>
  <LoadError v-if="error" :error="error" @retry="load" />
  <!-- A failed read keeps the record it read last on screen, under the line
       saying why. -->
  <template v-if="!record && !error">
    <SkeletonRows :rows="2" hint label="正在读取采集记录" />
    <SkeletonRows title :rows="4" hint />
  </template>
  <template v-else-if="record">
    <ListSection>
      <div class="summary px-inset pb-3 pt-3.5">
        <p
          class="title font-semibold m-0 break-all text-16"
          :lang="titleLang(record)"
        >
          {{ recordTitle(record) }}
        </p>
        <p
          class="state mx-0 mb-0 mt-1 text-14"
          :class="status ? TONES[status.tone] : 'text-subtle'"
          role="status"
        >
          {{ status?.label }}<template v-if="counts"> · {{ counts }}</template>
        </p>
        <progress
          v-if="!record.done"
          class="mt-2.5 appearance-none border-0 rounded-0.5 bg-fill h-1 w-full block overflow-hidden [&::-moz-progress-bar]:bg-link [&::-webkit-progress-bar]:bg-fill [&::-webkit-progress-value]:(bg-link [transition:width_300ms_ease])"
          :value="recordProgress(record)"
          max="1"
          aria-label="采集进度"
        />
        <dl
          class="leading-[1.5] mx-0 mb-0 mt-3 text-14 [&_dt]:(text-subtle flex-shrink-0 w-[4.5em]) [&_dd]:(m-0 min-w-0) [&>div]:(flex gap-3)"
        >
          <div>
            <dt>提交时间</dt>
            <dd><TimeText :at="record.created_at" form="long" /></dd>
          </div>
          <div v-if="record.finished_at && record.done">
            <dt>完成时间</dt>
            <dd><TimeText :at="record.finished_at" form="long" /></dd>
          </div>
          <div v-if="optionsText">
            <dt>选项</dt>
            <dd>{{ optionsText }}</dd>
          </div>
          <div v-if="record.members && !record.update">
            <dt>动态</dt>
            <dd>
              {{
                `已保存${record.members.complete}，不完整${record.members.partial}，失败${record.members.failed}，进行中${record.members.pending}`
              }}
            </dd>
          </div>
          <div v-if="record.relations">
            <dt>关系网</dt>
            <dd>{{ relationsText(record.relations) }}</dd>
          </div>
          <div v-if="additions">
            <dt>收藏</dt>
            <dd>{{ additions }}</dd>
          </div>
          <div v-if="record.media.total">
            <dt>媒体</dt>
            <dd>
              {{
                `已保存${record.media.ready}/${record.media.total}，失败${record.media.failed}`
              }}
            </dd>
          </div>
        </dl>
      </div>
      <ListButton
        v-if="record.saved && record.state !== 'failed'"
        label="查看收藏"
        chevron
        :to="collectionPage(record.collection_id)"
      />
      <ListButton v-if="record.url" label="打开原链接" :href="record.url" />
      <ListButton
        v-if="record.update && !record.done"
        :label="record.paused ? '继续' : '暂停'"
        :disabled="busy"
        @select="pause(!record.paused)"
      />
      <ListButton
        v-if="record.members && !record.done"
        label="中止"
        variant="destructive"
        :disabled="busy"
        @select="stop"
      />
      <ListButton
        v-if="record.pages?.capped"
        label="继续抓取"
        :disabled="busy"
        @select="continueTimeline()"
      />
      <ListButton
        v-if="record.pages?.more"
        label="抓取更多"
        :disabled="busy"
        @select="page('more')"
      />
      <ListButton
        v-if="record.pages?.more_1000"
        label="抓取1000条"
        :disabled="busy"
        @select="page('more1000')"
      />
      <ListButton
        v-if="record.pages?.failed"
        label="重试本页"
        :disabled="busy"
        @select="page('page_retry')"
      />
      <ListButton
        v-if="record.retryable"
        label="全部重试"
        :disabled="busy"
        @select="retryFailed()"
      />
      <ListButton
        v-if="record.done"
        :label="retryLabel"
        :disabled="busy"
        @select="retry"
      />
    </ListSection>
    <ListSection v-if="reasons.length" title="失败原因">
      <p v-for="reason in reasons" :key="reason.text" :class="LINE">
        <span :class="LINE_TEXT">{{ reason.text }}</span>
        <span v-if="reason.count > 1" :class="`${TRAILING} text-subtle`"
          >{{ reason.count }}项</span
        >
      </p>
    </ListSection>
    <!-- Saved media need no list: the summary already counts them. -->
    <ListSection
      v-if="failedMedia.length"
      :title="showAllMedia ? '媒体明细' : '未保存的媒体'"
    >
      <p v-for="m in media" :key="m.position" :class="LINE">
        <span :class="LINE_TEXT"
          >{{ mediaLabel(m)
          }}<small v-if="mediaHint(m)" :class="HINT">{{
            mediaHint(m)
          }}</small></span
        >
        <span :class="`${TRAILING} ${TONES[mediaStates[m.state].tone]}`">{{
          mediaStates[m.state].label
        }}</span>
      </p>
      <ListButton
        v-if="!showAllMedia && failedMedia.length < record.media_items.length"
        :label="`显示全部${record.media_items.length}项`"
        @select="showAllMedia = true"
      />
      <ListButton
        v-if="record.media_retryable && !record.profiles?.length"
        label="重试下载"
        :disabled="busy"
        @select="retryFailed(record.job_id)"
      />
    </ListSection>
    <template v-if="filters.length">
      <!-- Tabs that do not fit scroll, rather than wrap or squeeze. -->
      <div
        v-if="!heading"
        ref="tablist"
        class="tabs mx-gutter mb-3 p-0.5 overscroll-x-contain rounded-2.5 bg-fill flex gap-0.5 [scrollbar-width:none] overflow-x-auto [&::-webkit-scrollbar]:hidden"
        role="tablist"
        aria-label="记录明细"
        @keydown="tabKey"
      >
        <button
          v-for="option in filters"
          :id="tabID(option.value)"
          :key="option.value"
          type="button"
          role="tab"
          class="record-tab text-subtle font-medium px-2 py-1 text-center rounded-lg flex-[1_0_auto] min-h-8 whitespace-nowrap [transition:background_160ms_ease,color_160ms_ease] text-14 aria-[selected=true]:(text-text bg-card) focus-visible:outline-offset--2"
          :aria-selected="filter === option.value"
          :aria-controls="panelID"
          :tabindex="filter === option.value ? 0 : -1"
          @click="setFilter(option.value)"
        >
          {{ option.label }}
          <span class="text-subtle font-normal tabular-nums">{{
            option.count
          }}</span>
        </button>
      </div>
      <div
        :id="panelID"
        :role="heading ? undefined : 'tabpanel'"
        :aria-labelledby="heading ? undefined : tabID(filter ?? '')"
      >
        <!-- The profiles, each with how its parts went. -->
        <ListSection
          v-if="filter === 'profiles'"
          :title="heading"
          :footnote="
            record.more_profiles
              ? `另有${record.more_profiles}个账号`
              : undefined
          "
        >
          <template v-for="p in record.profiles" :key="p.collection_id">
            <div
              :class="`${LINE} profile opens cursor-pointer`"
              @pointerdown="press"
              @click="open"
              @auxclick="open"
            >
              <span :class="LINE_TEXT"
                ><span class="row-title block relative"
                  ><span
                    :lang="p.name ? p.lang : undefined"
                    aria-hidden="true"
                    >{{ accountTitle(p.url, p.handle, p.name) }}</span
                  ><AppLink
                    class="row-link rounded-sm pointer-events-none inset-0 absolute"
                    :to="collectionPage(p.collection_id)"
                    :aria-label="accountTitle(p.url, p.handle, p.name)" /></span
                ><small :class="HINT">{{ profilePartText(p) }}</small
                ><small v-if="p.error" :class="HINT">{{ p.error }}</small></span
              >
              <span class="text-subtle flex-shrink-0" aria-hidden="true"
                >›</span
              >
            </div>
            <div v-for="part in retryParts(p)" :key="part.id" :class="MEMBER">
              <span
                class="member-main py-2.5 pl-inset flex flex-1 gap-3 min-h-11 min-w-0 items-center last:pr-inset"
                ><span :class="LINE_TEXT"
                  >{{ part.label
                  }}<small :class="HINT">{{ part.detail }}</small></span
                ></span
              >
              <button
                type="button"
                :class="RETRY"
                :aria-label="`重试 ${profileHandle(p.url, p.handle)} ${part.label}`"
                :disabled="busy"
                @click="retryFailed(part.id)"
              >
                重试
              </button>
            </div>
            <ListButton
              v-if="canContinue(p)"
              label="继续抓取"
              :disabled="busy"
              @select="continueTimeline(p.collection_id)"
            />
          </template>
        </ListSection>
        <template v-else>
          <ListSection :title="heading">
            <div
              v-for="m in members"
              :key="m.job_id"
              :class="[MEMBER, memberLink(m) ? 'opens cursor-pointer' : '']"
              @pointerdown="press"
              @click="open"
              @auxclick="open"
            >
              <span
                class="member-main py-2.5 pl-inset flex flex-1 gap-3 min-h-11 min-w-0 items-center last:pr-inset"
              >
                <span :class="LINE_TEXT"
                  ><span class="row-title block relative"
                    ><span
                      :lang="titleLang(m)"
                      :aria-hidden="memberLink(m) ? 'true' : undefined"
                      >{{ memberTitle(m) }}</span
                    ><AppLink
                      v-if="memberLink(m)"
                      class="row-link rounded-sm pointer-events-none inset-0 absolute"
                      v-bind="memberLink(m)"
                      :aria-label="memberTitle(m)" /></span
                  ><small
                    v-for="reason in m.source_state
                      ? []
                      : m.error
                        ? [m.error]
                        : m.reasons"
                    :key="reason"
                    :class="HINT"
                    >{{ reason }}</small
                  ></span
                >
                <span
                  :class="`${TRAILING} ${TONES[stateStatus(m.state, m.waiting, m.source_state).tone]}`"
                  >{{
                    stateStatus(m.state, m.waiting, m.source_state).label
                  }}</span
                >
              </span>
              <button
                v-if="m.retryable"
                type="button"
                :class="RETRY"
                :aria-label="`重试 ${memberTitle(m)}`"
                :disabled="busy"
                @click="retryFailed(m.job_id)"
              >
                重试
              </button>
            </div>
            <div
              v-if="!members.length && membersLoading"
              class="px-inset py-4 gap-5.5 grid"
              role="status"
              aria-busy="true"
              aria-label="正在读取成员"
            >
              <SkeletonBox
                v-for="i in 3"
                :key="i"
                height="0.8125rem"
                :width="['58%', '44%', '52%'][i - 1]"
              />
            </div>
          </ListSection>
          <InfiniteLoader
            v-if="membersNext || membersError"
            :loading="membersLoading"
            :error="membersError"
            @more="loadMembers(!!membersNext)"
          />
        </template>
      </div>
    </template>
  </template>
</template>

<style scoped>
/* The hairlines run between rows of different kinds (a line, a member, a
   ListButton of its own component), which one class cannot say. */
.summary + :deep(.row)::before,
.line + .line::before,
.member + .member::before,
.line + :deep(.row)::before,
.member + :deep(.row)::before {
  content: '';
  position: absolute;
  inset: 0 0 auto var(--inset);
  height: 1px;
  background: var(--separator);
}
/* Shaded where a click opens the row: anywhere but its retry. */
.opens:active:not(:has(button:active)) {
  background: var(--fill);
}
@media (hover: hover) {
  .opens:hover:not(:has(button:hover)) {
    background: var(--fill);
  }
}
/* The ring keeps the open tab apart in dark themes, where the card is
   darker than the track. */
.record-tab[aria-selected='true'] {
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--text) 12%, transparent),
    0 1px 3px rgba(0, 0, 0, 0.12);
}
</style>
