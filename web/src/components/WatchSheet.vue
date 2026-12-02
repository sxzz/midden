<script setup vapor lang="ts">
import { computed, shallowRef, watch } from 'vue'
import {
  call,
  client,
  errorText,
  type IntervalUnit,
  type UpdatePreview,
  type Watch,
  type WatchEvery,
  type WatchTarget,
} from '../api'
import {
  defaultOptions,
  optionsBody,
  restoreOptions,
  type Options,
} from '../capture-options'
import { toast } from '../composables/useToast'
import { can } from '../user'
import {
  DEFAULT_EVERY,
  fitCount,
  lastRunStatus,
  MAX_COUNT,
  MIN_MINUTES,
  units,
  USER_MIN_MINUTES,
} from '../watches'
import CaptureOptions from './CaptureOptions.vue'
import AppLink from './ui/AppLink.vue'
import ChevronIcon from './ui/ChevronIcon.vue'
import SheetDialog from './ui/SheetDialog.vue'
import SkeletonBox from './ui/SkeletonBox.vue'
import TimeText from './ui/TimeText.vue'
/**
 * Scheduled updates of a profile or a folder: how often, and the options each run
 * uses, as the update sheet has them. Also where its watch is removed.
 */
const props = defineProps<{
  open: boolean
  target: WatchTarget
  /**
   * Another user's watch, as the admin's site-wide list has it: changed
   * and removed by its id, never made anew as the admin's own.
   */
  existing?: Watch
  /** What it updates, for the title (e.g. "@foo" or a folder name). */
  label?: string
}>()
/** A user other than the admin keeps to an hour at least. */
const minMinutes = computed(() => (can.admin ? MIN_MINUTES : USER_MIN_MINUTES))
const VALUE =
  'min-h-8 border-0 rounded-lg bg-fill text-15 text-inherit focus-visible:(outline-2 outline-link outline-offset-2 outline-solid)'
const emit = defineEmits<{
  /** Saved or removed (undefined). */
  changed: [watch: Watch | undefined]
  /** A link here navigates: the sheet should close. */
  navigate: []
  cancel: []
}>()
const current = shallowRef<Watch>()
const preview = shallowRef<UpdatePreview>()
const loaded = shallowRef(false)
const busy = shallowRef(false)
const error = shallowRef('')
const every = shallowRef<WatchEvery>(DEFAULT_EVERY)
const options = shallowRef<Options>(defaultOptions())
let request = 0
/** The form as loaded or last saved, to tell unsaved edits. */
const saved = shallowRef('')
const snapshot = () =>
  JSON.stringify({ every: every.value, options: options.value })
const dirty = computed(() => loaded.value && snapshot() !== saved.value)

async function load() {
  const n = ++request
  loaded.value = false
  error.value = ''
  current.value = undefined
  preview.value = undefined
  every.value = DEFAULT_EVERY
  options.value = defaultOptions()
  const target = props.target
  const given = props.existing
  const [found, covers] = await Promise.allSettled([
    given
      ? Promise.resolve({ items: [given] })
      : call(
          client.watches.$get({
            query: { target: target.target, id: target.id },
          }),
        ),
    // Which options apply; an empty folder has none to say, and shows all.
    // Another user's folder is none to read: all options show.
    given?.target === 'folder'
      ? Promise.reject(new Error('not read'))
      : call(client.updates.preview.$post({ json: { target } })),
  ])
  if (n !== request) return
  if (found.status === 'rejected') error.value = errorText(found.reason)
  else {
    const w = found.value.items[0]
    current.value = w
    if (w) {
      every.value = w.every
      options.value = restoreOptions(w.options)
    }
  }
  if (covers.status === 'fulfilled') preview.value = covers.value
  loaded.value = found.status === 'fulfilled'
  saved.value = snapshot()
}
watch(
  () => props.open,
  (open) => {
    if (open) void load()
    else ++request
  },
)
const title = computed(() =>
  props.label ? `定期更新 ${props.label}` : '定期更新',
)
const profiles = computed(() =>
  preview.value ? preview.value.profiles > 0 : true,
)
const posts = computed(() => (preview.value ? preview.value.posts > 0 : true))
const listable = computed(() =>
  preview.value ? preview.value.listable > 0 : true,
)

async function save() {
  if (busy.value || !loaded.value) return
  busy.value = true
  error.value = ''
  try {
    const body = {
      every: {
        unit: every.value.unit,
        count: fitCount(every.value.count, every.value.unit, minMinutes.value),
      },
      // Months and years count in the owner's zone: this browser's.
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      options: {
        ...optionsBody(options.value),
        relations: listable.value && options.value.relations,
      },
    }
    const written = await call(
      props.existing
        ? client.watches[':id'].$patch({
            param: { id: props.existing.id },
            json: body,
          })
        : client.watches.$put({ json: { ...props.target, ...body } }),
    )
    toast(current.value ? '已保存' : '已开启定期更新')
    current.value = written
    saved.value = snapshot()
    emit('changed', written)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function remove() {
  const w = current.value
  if (busy.value || !w) return
  busy.value = true
  error.value = ''
  try {
    await call(client.watches[':id'].$delete({ param: { id: w.id } }))
    toast('已取消定期更新')
    current.value = undefined
    emit('changed', undefined)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
/** The number typed, made one the server takes for the unit. */
function setCount(event: Event) {
  const input = event.target as HTMLInputElement
  const count = fitCount(
    Number(input.value),
    every.value.unit,
    minMinutes.value,
  )
  input.value = String(count)
  every.value = { ...every.value, count }
}
/**
 * What is typed counts at once, so choosing a unit right after typing
 * keeps the number; it is made one the server takes on leaving the field.
 */
function typeCount(event: Event) {
  const input = event.target as HTMLInputElement
  const count = Number(input.value)
  if (input.value && Number.isFinite(count))
    every.value = { ...every.value, count }
}
function setUnit(event: Event) {
  const unit = (event.target as HTMLSelectElement).value as IntervalUnit
  every.value = {
    unit,
    count: fitCount(every.value.count, unit, minMinutes.value),
  }
}
</script>

<template>
  <SheetDialog
    :open="open"
    :error="error"
    :title="title"
    :dirty="dirty"
    wide
    @cancel="emit('cancel')"
  >
    <div
      v-if="!loaded && !error"
      class="text-subtle leading-[1.5] m-0 px-4 py-2.5 gap-2.5 grid shadow-[inset_0_1px_0_var(--separator)] text-13"
      role="status"
      aria-busy="true"
      aria-label="正在读取定期更新"
    >
      <SkeletonBox height="0.8125rem" width="58%" />
      <SkeletonBox height="0.8125rem" width="40%" />
    </div>
    <template v-if="loaded">
      <div
        v-if="current"
        class="mt-3 px-inset py-2.5 shadow-[inset_0_1px_0_var(--separator)]"
      >
        <p class="fact text-subtle leading-[1.6] m-0 text-14">
          <template v-if="current.enabled"
            >下次<TimeText :at="current.next_run_at"
          /></template>
          <template v-else>已关闭</template>
        </p>
        <p
          v-if="current.last_run"
          class="fact text-subtle leading-[1.6] m-0 text-14"
        >
          <AppLink
            class="text-link"
            :to="{ name: 'capture', params: { id: current.last_run.id } }"
            @navigate="emit('navigate')"
            >上次<TimeText :at="current.last_run.created_at" /> ·
            {{ lastRunStatus(current.last_run).label }}</AppLink
          >
        </p>
        <p
          v-if="current.error"
          class="fact text-destructive leading-[1.6] m-0 text-14"
        >
          上次未开始：{{ current.error }}
        </p>
      </div>
      <div
        class="every ml-inset py-1.5 pl-0 pr-inset flex gap-3 min-h-12 shadow-[inset_0_1px_0_var(--separator)] items-center justify-between text-15 first:mt-3"
        role="group"
        aria-label="频率"
      >
        <span
          >频率<small class="text-subtle block text-13"
            >{{
              can.admin ? '最短5分钟' : '最短1小时'
            }}；上一次还没结束时跳过这一次，10分钟内有人更新过的也跳过</small
          ></span
        >
        <span class="flex flex-none gap-1.5 items-center"
          >每<input
            :class="[VALUE, 'w-18 px-2.5 py-1 text-right']"
            type="number"
            inputmode="numeric"
            min="1"
            :max="MAX_COUNT"
            step="1"
            aria-label="间隔"
            :value="every.count"
            :disabled="busy"
            @input="typeCount"
            @change="setCount" /><span class="flex-none relative"
            ><select
              :class="[VALUE, 'appearance-none py-1 pr-7.5 pl-2.5']"
              aria-label="单位"
              :value="every.unit"
              :disabled="busy"
              @change="setUnit"
            >
              <option v-for="u in units" :key="u.value" :value="u.value">
                {{ u.label }}
              </option></select
            ><ChevronIcon
              class="pointer-events-none right-1 top-[calc(50%-0.75rem)] absolute" /></span
        ></span>
      </div>
      <CaptureOptions
        v-model="options"
        :profiles="profiles"
        :posts="posts"
        :relations="listable"
        :disabled="busy"
      />
    </template>
    <p
      v-if="error"
      class="text-destructive leading-[1.5] m-0 px-4 py-2.5 shadow-[inset_0_1px_0_var(--separator)] text-13"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <button
        type="button"
        class="action primary"
        :disabled="busy || !loaded"
        @click="save"
      >
        {{ current ? '保存' : '开启定期更新' }}
      </button>
      <button
        v-if="current && can.tidy"
        type="button"
        class="action destructive"
        :disabled="busy"
        @click="remove"
      >
        取消定期更新
      </button>
    </template>
  </SheetDialog>
</template>
