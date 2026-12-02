<script setup vapor lang="ts">
import { onActivated, shallowRef, watch as watchRef } from 'vue'
import { call, client, errorText, type Watch } from '../api'
import { useRetry } from '../composables/useRetry'
import { toastFailure } from '../composables/useToast'
import { can, initiatorName } from '../user'
import { lastRunStatus, watchSummary, watchTitle } from '../watches'
import ConfirmSheet from './ConfirmSheet.vue'
import AppLink from './ui/AppLink.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import SkeletonRows from './ui/SkeletonRows.vue'
import TimeText from './ui/TimeText.vue'
import WatchSheet from './WatchSheet.vue'

// Captures -> Scheduled Updates: one's own watched profiles and folders;
// the admin may switch to everyone's (`scope=all`), and pause, change or
// delete any of them there.
const SCOPES = [
  { value: 'mine', label: '我的' },
  { value: 'all', label: '全站' },
]
const SWITCH =
  'relative mr-1 mb-0 mt-0 ml-0 h-7 w-11.5 flex-none cursor-pointer appearance-none rounded-3.5 bg-fill [transition:background_160ms_ease] checked:bg-link disabled:(cursor-default opacity-50) after:(content-empty absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] [transition:transform_160ms_ease]) checked:after:translate-x-4.5 motion-reduce:(transition-none after:transition-none)'
const ACTION = 'min-h-12 px-2.5 text-15 not-disabled:pressable last:pr-inset'
const HINT = 'hint block text-13 leading-[1.45]'
const items = shallowRef<Watch[]>()
/** How many a user other than the admin may have, and has. */
const limit = shallowRef<{ max: number; used: number }>()
const scope = shallowRef('mine')
const error = shallowRef('')
const busy = shallowRef(false)
const editing = shallowRef<Watch>()
const removing = shallowRef<Watch>()

let request = 0
async function load() {
  const n = ++request
  try {
    const page = await call(
      client.watches.$get({
        query: scope.value === 'all' ? { scope: 'all' } : {},
      }),
    )
    if (n !== request) return
    items.value = page.items
    limit.value = 'limit' in page ? page.limit : undefined
    error.value = ''
  } catch (e) {
    if (n === request) error.value = errorText(e)
  }
}
onActivated(load)
watchRef(scope, () => {
  items.value = undefined
  void load()
})
defineExpose({ load })

const targetRoute = (w: Watch) =>
  w.target === 'folder'
    ? { name: 'folder', params: { id: w.target_id } }
    : { name: 'collection', params: { id: w.target_id } }

const replace = (w: Watch) => {
  items.value = items.value?.map((item) => (item.id === w.id ? w : item))
}

async function setEnabled(w: Watch, enabled: boolean) {
  if (busy.value) return
  busy.value = true
  try {
    replace(
      await call(
        client.watches[':id'].$patch({
          param: { id: w.id },
          json: { enabled },
        }),
      ),
    )
  } catch (e) {
    toastFailure(e)
    // The switch shows what the server has.
    items.value = [...(items.value ?? [])]
  } finally {
    busy.value = false
  }
}
async function remove() {
  const w = removing.value
  if (!w || busy.value) return
  busy.value = true
  try {
    await call(client.watches[':id'].$delete({ param: { id: w.id } }))
    items.value = items.value?.filter((item) => item.id !== w.id)
    if (limit.value && !w.by)
      limit.value = { ...limit.value, used: limit.value.used - 1 }
    removing.value = undefined
  } catch (e) {
    removing.value = undefined
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
function changed(w: Watch | undefined) {
  const edited = editing.value
  editing.value = undefined
  if (w) replace(w)
  else if (edited)
    items.value = items.value?.filter((item) => item.id !== edited.id)
}
const checked = (event: Event) => (event.target as HTMLInputElement).checked
// Not read: read again when it may work now.
useRetry(() => !!error.value, load)
</script>

<template>
  <!-- Under Captures' Scheduled Updates tab, which names it already. -->
  <div
    v-if="can.admin || limit"
    class="toolbar mx-gutter mb-2 flex gap-3 items-center justify-between"
  >
    <SegmentedControl
      v-if="can.admin"
      v-model="scope"
      class="scope w-40"
      label="定期更新的范围"
      :options="SCOPES"
    />
    <p v-if="limit" class="used text-subtle m-0 text-13">
      已用 {{ limit.used }} / {{ limit.max }}
    </p>
  </div>
  <SkeletonRows
    v-if="!items && !error"
    :rows="3"
    hint
    label="正在读取定期更新"
  />
  <ListSection v-if="items || error">
    <p
      v-if="error"
      class="leading-[1.5] m-0 px-inset py-3.5 text-15"
      role="alert"
    >
      {{ error }}
    </p>
    <ListButton v-if="error" label="重试" @select="load" />
    <p
      v-else-if="!items?.length"
      class="text-subtle leading-[1.5] m-0 px-inset py-3.5 text-15"
    >
      没有定期更新
    </p>
    <div
      v-for="w in items"
      :key="w.id"
      class="watch pl-inset hairline-between flex gap-2 min-h-14 [--hairline-start:var(--inset)] items-center"
    >
      <div class="py-2.5 flex-1 min-w-0 [overflow-wrap:anywhere] text-16">
        <!-- Another user's folder is not one to open. -->
        <span
          v-if="w.by !== undefined && w.target === 'folder'"
          class="name text-text"
          >{{ watchTitle(w) }}</span
        >
        <AppLink v-else class="name text-text" :to="targetRoute(w)">{{
          watchTitle(w)
        }}</AppLink>
        <small v-if="w.by !== undefined" :class="`${HINT} owner text-subtle`">{{
          initiatorName(w.by)
        }}</small>
        <small :class="`${HINT} text-subtle`">{{ watchSummary(w) }}</small>
        <small :class="`${HINT} text-subtle`"
          ><template v-if="w.enabled"
            >下次<TimeText :at="w.next_run_at" /></template
          ><template v-else>已关闭</template></small
        >
        <small v-if="w.last_run" :class="`${HINT} text-subtle`">
          <AppLink
            class="text-link"
            :to="{ name: 'capture', params: { id: w.last_run.id } }"
            >上次<TimeText :at="w.last_run.created_at" /> ·
            {{ lastRunStatus(w.last_run).label }}</AppLink
          >
        </small>
        <small v-if="w.error" :class="`${HINT} text-destructive`"
          >上次未开始：{{ w.error }}</small
        >
      </div>
      <div class="flex flex-shrink-0 items-center">
        <input
          :class="['switch', SWITCH]"
          type="checkbox"
          role="switch"
          :aria-label="`开启 ${watchTitle(w)} 的定期更新`"
          :checked="w.enabled"
          :disabled="busy"
          @change="setEnabled(w, checked($event))"
        />
        <button
          type="button"
          :class="`${ACTION} text-link`"
          :aria-label="`编辑 ${watchTitle(w)} 的定期更新`"
          :disabled="busy"
          @click="editing = w"
        >
          编辑
        </button>
        <button
          v-if="can.tidy"
          type="button"
          :class="`${ACTION} text-destructive`"
          :aria-label="`删除 ${watchTitle(w)} 的定期更新`"
          :disabled="busy"
          @click="removing = w"
        >
          删除
        </button>
      </div>
    </div>
  </ListSection>
  <WatchSheet
    :open="!!editing"
    :target="{
      target: editing?.target ?? 'collection',
      id: editing?.target_id ?? '',
    }"
    :existing="editing?.by !== undefined ? editing : undefined"
    :label="editing && watchTitle(editing)"
    @changed="changed"
    @navigate="editing = undefined"
    @cancel="editing = undefined"
  />
  <ConfirmSheet
    :open="!!removing"
    :title="`取消 ${removing ? watchTitle(removing) : ''} 的定期更新？`"
    confirm-label="取消定期更新"
    :busy="busy"
    @confirm="remove"
    @cancel="removing = undefined"
  />
</template>
