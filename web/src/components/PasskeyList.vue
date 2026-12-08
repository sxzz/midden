<script setup vapor lang="ts">
import { computed, shallowRef } from 'vue'
import { call, client, errorText, type Passkey } from '../api'
import { toast, toastFailure } from '../composables/useToast'
import {
  createPasskey,
  defaultPasskeyName,
  passkeyError,
  passkeysUnavailable,
} from '../passkey'
import ConfirmSheet from './ConfirmSheet.vue'
import FolderNameSheet from './FolderNameSheet.vue'
import ListRow from './ui/ListRow.vue'
import ListSection from './ui/ListSection.vue'
import SwitchRow from './ui/SwitchRow.vue'
import TimeText from './ui/TimeText.vue'
// The passkeys among a user's login methods (LoginMethods, which reads
// them): each with its domain and when it was made and last used, renamed
// or deleted, and a new one for this domain.
const props = defineProps<{
  items: Passkey[]
  /** Whether one may be deleted: not when it is their last login method. */
  removable: boolean
  /** Read the login methods again, after a change. */
  load: () => Promise<void>
}>()

const busy = shallowRef(false)
const renaming = shallowRef<Passkey>()
const renameError = shallowRef('')
const removing = shallowRef<Passkey>()
const unavailable = passkeysUnavailable()
const passkeys = client['login-methods'].passkeys

async function add() {
  if (busy.value || unavailable) return
  busy.value = true
  try {
    const passkey = await createPasskey(defaultPasskeyName())
    toast(`已添加 ${passkey.name}。`)
    await props.load()
  } catch (e) {
    const message = passkeyError(e)
    if (message) toast(message)
  } finally {
    busy.value = false
  }
}
function openRename(p: Passkey) {
  renameError.value = ''
  renaming.value = p
}
async function rename(name: string) {
  const p = renaming.value
  if (!p || busy.value) return
  busy.value = true
  try {
    await call(passkeys[':id'].$patch({ param: { id: p.id }, json: { name } }))
    renaming.value = undefined
    await props.load()
  } catch (e) {
    renameError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
const footnote = computed(
  () =>
    [
      props.items.length && !props.removable && '唯一的登录方式，不能删除。',
      unavailable && `${unavailable}。`,
    ]
      .filter(Boolean)
      .join('') || undefined,
)
/** The only passkey left: deleting it leaves Telegram to sign in with. */
const last = computed(() => props.items.length === 1)
// Losing a passkey may mean it was lost: by default the browsers it signed
// in go too, every one but this.
const signOutOthers = shallowRef(true)
function openRemove(p: Passkey) {
  signOutOthers.value = true
  removing.value = p
}
async function remove() {
  const p = removing.value
  if (!p || busy.value) return
  busy.value = true
  try {
    await call(
      passkeys[':id'].$delete({
        param: { id: p.id },
        query: signOutOthers.value ? { sign_out_others: 'true' } : {},
      }),
    )
    removing.value = undefined
  } catch (e) {
    removing.value = undefined
    toastFailure(e)
  } finally {
    // Refused too: what may be removed has changed since it was read.
    await props.load()
    busy.value = false
  }
}
</script>

<template>
  <ListSection title="通行密钥" :footnote="footnote">
    <p v-if="!items.length" class="text-subtle list-notice">没有通行密钥</p>
    <ListRow v-for="p in items" :key="p.id" as="div" class="passkey">
      {{ p.name }}
      <template #hint
        ><template v-if="p.rp_id">{{ p.rp_id }} · </template>创建于<TimeText
          :at="p.created_at" /><template v-if="p.last_used_at">
          · 最近使用于<TimeText :at="p.last_used_at" /></template
      ></template>
      <template #actions>
        <button
          type="button"
          class="row-action text-text"
          :aria-label="`重命名 ${p.name}`"
          :disabled="busy"
          @click="openRename(p)"
        >
          重命名
        </button>
        <button
          v-if="removable"
          type="button"
          class="row-action text-destructive"
          :aria-label="`删除 ${p.name}`"
          :disabled="busy"
          @click="openRemove(p)"
        >
          删除
        </button>
      </template>
    </ListRow>
    <ListRow
      label="添加通行密钥"
      :disabled="busy || !!unavailable"
      @select="add"
    />
  </ListSection>
  <FolderNameSheet
    :open="!!renaming"
    title="重命名通行密钥"
    confirm-label="保存"
    placeholder="名称"
    :name="renaming?.name"
    :busy="busy"
    :error="renameError"
    @submit="rename"
    @cancel="renaming = undefined"
  />
  <ConfirmSheet
    :open="!!removing"
    :title="`删除 ${removing?.name ?? ''}？`"
    :description="
      last
        ? '之后只能用Telegram登录；可向Bot发送 /passkey 添加新的通行密钥。'
        : undefined
    "
    confirm-label="删除通行密钥"
    :busy="busy"
    @confirm="remove"
    @cancel="removing = undefined"
  >
    <SwitchRow
      v-model="signOutOthers"
      label="同时退出所有其他设备"
      :disabled="busy"
    />
  </ConfirmSheet>
</template>
