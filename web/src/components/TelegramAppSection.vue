<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { call, client, errorText, type TelegramApp } from '../api'
import FolderNameSheet from './FolderNameSheet.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'

// Settings -> Admin Panel -> Telegram: the application (my.telegram.org)
// that Telegram capture accounts sign in as. Its two values are saved one
// at a time; capture works once both are set.
const HASH = /^[0-9a-f]{32}$/i
const props = defineProps<{
  /** Undefined until the instance is read. */
  app?: TelegramApp
}>()
const emit = defineEmits<{ saved: [app: TelegramApp] }>()
const editing = shallowRef<'api_id' | 'api_hash'>()
const busy = shallowRef(false)
const error = shallowRef('')

const state = computed(() => {
  if (!props.app) return ''
  const { api_id, api_hash } = props.app
  if (api_id && api_hash) return '已配置，可以添加Telegram采集账号。'
  if (!api_id && !api_hash) return '未配置，Telegram采集不可用。'
  return `未配置完：还需填写${api_id ? 'api_hash' : 'api_id'}。`
})

function open(field: 'api_id' | 'api_hash') {
  error.value = ''
  editing.value = field
}
async function save(text: string) {
  const field = editing.value
  if (busy.value || !field) return
  const value = text.trim()
  let json: { api_id?: number | null; api_hash?: string | null }
  if (field === 'api_id') {
    const id = Number(value)
    if (value && (!Number.isInteger(id) || id < 1 || id > 2_147_483_647)) {
      error.value = 'api_id是一个正整数'
      return
    }
    json = { api_id: value ? id : null }
  } else {
    if (value && !HASH.test(value)) {
      error.value = 'api_hash是32位十六进制字符'
      return
    }
    json = { api_hash: value || null }
  }
  busy.value = true
  try {
    const next = await call(client.instance['telegram-app'].$put({ json }))
    editing.value = undefined
    emit('saved', next)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ListSection
    footnote="在my.telegram.org的「API development tools」中创建应用后得到。留空保存即清除。"
  >
    <p
      class="state m-0 px-inset py-3.5 hairline-between [--hairline-start:var(--inset)] text-16"
    >
      {{ state }}
    </p>
    <ListButton
      variant="plain"
      label="api_id"
      :trailing="app?.api_id ? String(app.api_id) : '未填写'"
      chevron
      @select="open('api_id')"
    />
    <ListButton
      variant="plain"
      label="api_hash"
      :trailing="app?.api_hash ?? '未填写'"
      chevron
      @select="open('api_hash')"
    />
  </ListSection>
  <FolderNameSheet
    :open="editing === 'api_id'"
    title="api_id"
    confirm-label="保存"
    :name="app?.api_id ? String(app.api_id) : ''"
    placeholder=""
    label="api_id"
    :maxlength="10"
    numeric
    optional
    :busy="busy"
    :error="error"
    @submit="save"
    @cancel="editing = undefined"
  />
  <FolderNameSheet
    :open="editing === 'api_hash'"
    title="api_hash"
    confirm-label="保存"
    :name="app?.api_hash ?? ''"
    placeholder=""
    label="api_hash"
    :maxlength="32"
    optional
    :busy="busy"
    :error="error"
    @submit="save"
    @cancel="editing = undefined"
  />
</template>
