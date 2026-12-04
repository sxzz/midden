<script setup vapor lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import {
  call,
  client,
  errorText,
  type Account,
  type AccountPlatform,
  type Accounts,
} from '../api'
import { useDelayedFlag } from '../composables/useDelayedFlag'
import { toast, toastFailure } from '../composables/useToast'
import { DEFAULT_PLATFORM } from '../platforms'
import { can } from '../user'
import AddAccountSheet from './AddAccountSheet.vue'
import ConfirmSheet from './ConfirmSheet.vue'
import TelegramLoginSheet from './TelegramLoginSheet.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SkeletonRows from './ui/SkeletonRows.vue'

// Captures -> Capture Accounts: the accounts each platform captures with, in a dialog
// (AccountsDialog).
const AT_PREFIX = /^@/
const data = shallowRef<Accounts>()
const loading = shallowRef(true)
const error = shallowRef('')
const busy = shallowRef(false)
/**
 * The rows show a save as disabled only once it is slow: a quick one, most
 * of them, would grey everything out and back, a flicker (`busy` alone
 * keeps a second request from starting meanwhile).
 */
const saving = useDelayedFlag(() => busy.value)
/** The platform whose add-account sheet is open. */
const adding = shallowRef<AccountPlatform>()
const addError = shallowRef('')
const removing = shallowRef<Account>()
const addable = computed(() =>
  data.value?.platforms.some((p) => p.can_add || p.login),
)
/** Telegram signs its accounts in itself, by QR code. */
const signingIn = shallowRef(false)

async function load() {
  loading.value = true
  try {
    const accounts = await call(client.accounts.$get())
    accounts.platforms.sort(
      (a, b) =>
        Number(b.id === DEFAULT_PLATFORM) - Number(a.id === DEFAULT_PLATFORM),
    )
    data.value = accounts
    error.value = ''
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
// The bot can change the selection too; read it whenever the dialog opens.
onMounted(load)

function label(a: Account) {
  if (!a.username) return a.name
  const handle = `@${a.username.replace(AT_PREFIX, '')}`
  return a.name ? `${handle} · ${a.name}` : handle
}
function accountsOf(platform: string) {
  return data.value?.accounts.filter((a) => a.platform === platform) || []
}
/**
 * Whether this user may choose a source: their own account always; the
 * public source or a shared account is everyone's choice, the admin's to
 * change, anyone else's only to go back to (`shared_account_id`).
 */
function choosable(p: AccountPlatform, a?: Account) {
  if (can.admin || a?.scope === 'personal') return true
  return (p.shared_account_id ?? '') === (a?.id ?? '')
}
/** Removing is the admin's for shared accounts, anyone's for their own. */
const removable = (a: Account) => can.admin || a.scope === 'personal'
function openAdd(platform: AccountPlatform) {
  addError.value = ''
  adding.value = platform
}

/** The accounts as they are once `account` is chosen for `platform`. */
function chosen(accounts: Accounts, platform: string, account: string) {
  return {
    ...accounts,
    platforms: accounts.platforms.map((p) =>
      p.id === platform ? { ...p, selected_account_id: account } : p,
    ),
    accounts: accounts.accounts.map((a) =>
      a.platform === platform ? { ...a, selected: a.id === account } : a,
    ),
  }
}

async function select(platform: string, account = '') {
  if (busy.value || !data.value) return
  busy.value = true
  const before = data.value
  // Shown chosen at once; the answer, or the failure, settles it.
  data.value = chosen(before, platform, account)
  try {
    data.value = await call(
      client.accounts.selection.$put({
        json: { platform, account_id: account },
      }),
    )
  } catch (e) {
    data.value = before
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
async function add(credential: string, name: string, personal: boolean) {
  const platform = adding.value?.id
  if (!platform || busy.value) return
  busy.value = true
  addError.value = ''
  try {
    const account = await call(
      client.accounts.$post({
        json: {
          platform,
          credential,
          name,
          scope: personal ? 'personal' : 'shared',
        },
      }),
    )
    adding.value = undefined
    toast(`已添加并选择 ${label(account)}。`)
    await load()
  } catch (e) {
    addError.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function signedIn(id: string) {
  signingIn.value = false
  await load()
  const account = data.value?.accounts.find((a) => a.id === id)
  toast(account ? `已添加并选择 ${label(account)}。` : '已添加账号。')
}
async function remove() {
  const account = removing.value
  if (!account || busy.value) return
  busy.value = true
  try {
    await call(client.accounts[':id'].$delete({ param: { id: account.id } }))
    removing.value = undefined
    await load()
  } catch (e) {
    removing.value = undefined
    toastFailure(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <template v-if="loading && !data">
    <SkeletonRows title :rows="2" label="正在读取采集账号" />
    <SkeletonRows title :rows="2" />
  </template>
  <ListSection v-else-if="error && !data">
    <p
      class="leading-[1.5] m-0 px-inset py-3.5 hairline-between [--hairline-start:var(--inset)] text-15"
      role="alert"
    >
      {{ error }}
    </p>
    <ListButton label="重试" @select="load" />
  </ListSection>
  <template v-else-if="data">
    <template v-for="p in data.platforms" :key="p.id">
      <ListSection
        v-if="p.public || p.can_add || p.login || accountsOf(p.id).length"
        :title="p.name"
      >
        <p
          v-if="!p.public && !p.selected_account_id"
          class="leading-[1.5] m-0 px-inset py-3.5 hairline-between [--hairline-start:var(--inset)] text-15"
        >
          {{ p.name }} 需要先添加并选择一个账号才能采集。
        </p>
        <ListButton
          v-if="p.public"
          label="公共来源"
          :trailing="p.selected_account_id ? '' : '✓'"
          :disabled="saving || !choosable(p)"
          @select="select(p.id)"
        />
        <div
          v-for="a in accountsOf(p.id)"
          :key="a.id"
          class="account hairline-between flex [--hairline-start:var(--inset)]"
        >
          <button
            type="button"
            class="text-text py-2.75 pl-inset flex flex-1 gap-3 min-h-12 min-w-0 items-center text-16 focus-visible:outline-offset--2 not-disabled:pressable disabled:opacity-100"
            :class="removable(a) ? 'pr-18' : 'pr-inset'"
            :disabled="saving || a.state !== 'ready' || !choosable(p, a)"
            :aria-pressed="a.selected"
            @click="select(p.id, a.id)"
          >
            <span class="flex-1 min-w-0"
              >{{ label(a)
              }}<small
                v-if="a.state !== 'ready'"
                class="text-destructive block text-13"
                >需重新授权</small
              ><small
                v-else-if="a.scope === 'personal'"
                class="scope text-subtle block text-13"
                >仅自己使用</small
              ><small
                v-else-if="!can.admin"
                class="scope text-subtle block text-13"
                >共享账号{{ choosable(p, a) ? '' : '，由管理员选择' }}</small
              ></span
            ><span
              v-if="a.selected"
              class="text-link shrink-0 text-15"
              aria-hidden="true"
              >✓</span
            >
          </button>
          <button
            v-if="removable(a)"
            type="button"
            class="row-action text-destructive right-0 top-1/2 absolute -translate-y-1/2"
            :aria-label="`删除 ${label(a)}`"
            :disabled="saving"
            @click="removing = a"
          >
            删除
          </button>
        </div>
        <ListButton
          v-if="p.can_add"
          label="添加账号"
          :disabled="saving"
          @select="openAdd(p)"
        />
        <ListButton
          v-if="p.login === 'qr'"
          label="扫码登录"
          :disabled="saving"
          @select="signingIn = true"
        />
      </ListSection>
    </template>
    <p
      v-if="!addable"
      class="text-subtle leading-[1.6] m-0 px-8 py-12 text-center text-15"
    >
      没有支持添加账号的平台。
    </p>
  </template>
  <ConfirmSheet
    :open="!!removing"
    :title="`删除 ${removing ? label(removing) : ''}？`"
    :description="
      data?.platforms.find((p) => p.id === removing?.platform)?.public
        ? '正在使用此账号时，新保存改用公共来源。'
        : '删除后，需要选择其他账号或重新添加才能采集。'
    "
    confirm-label="删除账号"
    :busy="busy"
    @confirm="remove"
    @cancel="removing = undefined"
  />
  <TelegramLoginSheet
    :open="signingIn"
    @done="signedIn"
    @cancel="signingIn = false"
  />
  <AddAccountSheet
    :open="!!adding"
    :name="adding?.name ?? ''"
    :help="adding?.help"
    :busy="busy"
    :error="addError"
    @submit="add"
    @cancel="adding = undefined"
  />
</template>
