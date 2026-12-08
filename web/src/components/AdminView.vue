<script setup vapor lang="ts">
import { computed, defineVaporAsyncComponent, shallowRef } from 'vue'
import {
  call,
  client,
  type LibrarySize,
  type LitestreamStatus,
  type TelegramApp,
  type TelegramStorage,
} from '../api'
import { onShown } from '../composables/useShown'
import { toast, toastFailure } from '../composables/useToast'
import BackupSection from './BackupSection.vue'
import ConfirmSheet from './ConfirmSheet.vue'
import OriginList from './OriginList.vue'
import TelegramAppSection from './TelegramAppSection.vue'
import TelegramPreviewSection from './TelegramPreviewSection.vue'
import TelegramStorageSection from './TelegramStorageSection.vue'
import ListRow from './ui/ListRow.vue'
import ListSection from './ui/ListSection.vue'

// Settings' sections under 「管理」, one at a time (settings-sections.ts):
// the domains the app may be used from; what storage is used (on a
// development server, with deleting everything below it); the background
// jobs; where Litestream replicates the database; the Telegram application
// capture accounts sign in as, and, with a bot, the chat inline mode stores
// media in and the groups it previews links in. Users and public links have
// views of their own.
// The charts and the job list load with their pages, not with the app.
const StorageView = defineVaporAsyncComponent(() => import('./StorageView.vue'))
const JobsView = defineVaporAsyncComponent(() => import('./JobsView.vue'))
/** The section shown, from the address (see SettingsView). */
defineProps<{ page: string }>()
const emit = defineEmits<{
  /** Everything saved was deleted; lists must not show it any more. */
  cleared: []
}>()
const dev = shallowRef(false)
const litestream = shallowRef<LitestreamStatus>()
const telegramApp = shallowRef<TelegramApp>()
const telegramStorage = shallowRef<TelegramStorage>()
async function loadInstance() {
  try {
    const instance = await call(client.instance.$get())
    dev.value = instance.dev
    telegramApp.value = instance.telegram_app
    telegramStorage.value = instance.telegram_storage ?? undefined
    litestream.value = instance.litestream.enabled
      ? instance.litestream
      : undefined
  } catch {
    dev.value = false
    litestream.value = undefined
  }
}
onShown(loadInstance)

const busy = shallowRef(false)
/** What deleting everything would remove, read when the sheet opens. */
const library = shallowRef<LibrarySize>()
const clearing = shallowRef(false)
const clearDescription = computed(() => {
  const v = library.value
  if (!v) return ''
  return `${v.collections}条收藏、${v.records}条采集记录${v.running ? `（${v.running}条进行中）` : ''}，无法恢复。`
})
async function askClear() {
  if (busy.value) return
  busy.value = true
  try {
    library.value = await call(client.library.$get())
    clearing.value = true
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
async function clearAll() {
  if (busy.value) return
  busy.value = true
  try {
    const v = await call(
      client.library['delete-all'].$post({ json: { confirm: 'delete all' } }),
    )
    clearing.value = false
    toast(`已删除${v.collections}条收藏和${v.records}条采集记录。`)
    emit('cleared')
  } catch (e) {
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <OriginList v-if="page === 'origins'" bare />
  <StorageView v-else-if="page === 'storage'" />
  <JobsView v-else-if="page === 'jobs'" />
  <template v-else-if="page === 'backup'">
    <BackupSection
      v-if="litestream"
      :status="litestream"
      bare
      @saved="litestream = $event"
    />
    <p v-else class="text-subtle mx-gutter mb-5.5 mt-0 px-1 text-15">
      没有配置Litestream。
    </p>
  </template>
  <template v-else-if="page === 'telegram'">
    <TelegramAppSection :app="telegramApp" @saved="telegramApp = $event" />
    <TelegramStorageSection
      v-if="telegramStorage"
      :storage="telegramStorage"
      @saved="telegramStorage = $event"
    />
    <TelegramPreviewSection v-if="telegramStorage" />
  </template>
  <ListSection v-if="page === 'storage' && dev" title="开发模式">
    <ListRow
      label="删除全部收藏和采集记录"
      variant="destructive"
      :disabled="busy"
      @select="askClear"
    />
  </ListSection>
  <ConfirmSheet
    v-if="dev"
    :open="clearing"
    title="删除全部收藏和采集记录？"
    :description="clearDescription"
    confirm-label="永久删除"
    phrase="删除全部"
    :busy="busy"
    @confirm="clearAll"
    @cancel="clearing = false"
  />
</template>
