<script setup vapor lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { call, client, errorText, type AccountLogin } from '../api'
import { qrPath } from '../qr'
import { can } from '../user'
import SheetDialog from './ui/SheetDialog.vue'
import Spinner from './ui/Spinner.vue'

// Capture Accounts -> Telegram -> scan to log in: the account's Telegram app scans
// a QR code shown here, and an account with two-step verification is then
// asked for its password. The login lives on the server for a few minutes;
// this follows it by asking how it stands.
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{
  /** Signed in: the capture account it made. */
  done: [accountId: string]
  cancel: []
}>()
const POLL_MS = 1000
const LABEL = 'block mb-2 text-13 font-semibold text-subtle'
const FIELD =
  'leading-[1.55] px-3.25 py-2.75 border-0 rounded-xl bg-fill w-full block placeholder:text-subtle'
const SWITCH =
  'relative h-7 w-11.5 flex-none cursor-pointer appearance-none rounded-3.5 bg-fill m-0 [transition:background_160ms_ease] checked:bg-link disabled:(cursor-default opacity-50) after:(content-empty absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] [transition:transform_160ms_ease]) checked:after:translate-x-4.5 motion-reduce:(transition-none after:transition-none)'

const login = shallowRef<AccountLogin>()
const error = shallowRef('')
const busy = shallowRef(false)
const personal = shallowRef(false)
const name = shallowRef('')
const password = shallowRef('')
let timer: ReturnType<typeof setTimeout> | undefined

const state = computed(() => login.value?.state)
const qr = computed(() =>
  login.value?.qr_url ? qrPath(login.value.qr_url) : undefined,
)
/** Nothing running: the form to start one, or what the last one came to. */
const idle = computed(() => !login.value || state.value === 'failed')
const title = computed(() =>
  state.value === 'password' || state.value === 'checking'
    ? '输入两步验证密码'
    : '扫码登录Telegram',
)

function stop() {
  clearTimeout(timer)
  timer = undefined
}
function follow() {
  stop()
  timer = setTimeout(poll, POLL_MS)
}
async function poll() {
  const id = login.value?.id
  if (!id || !props.open) return
  try {
    const next = await call(
      client['account-logins'][':id'].$get({ param: { id } }),
    )
    if (login.value?.id !== id) return
    login.value = next
    settle(next)
  } catch (e) {
    if (login.value?.id !== id) return
    // The server forgot it (a restart, or long finished): start over.
    login.value = undefined
    error.value = errorText(e)
  }
}
function settle(next: AccountLogin) {
  if (next.state === 'done' && next.account_id) {
    stop()
    emit('done', next.account_id)
  } else if (next.state === 'failed') {
    stop()
    error.value = next.error ?? '登录失败，请重新开始'
  } else follow()
}

async function start() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  password.value = ''
  try {
    const next = await call(
      client['account-logins'].$post({
        json: {
          platform: 'telegram',
          scope: personal.value || !can.admin ? 'personal' : 'shared',
          ...(name.value.trim() ? { name: name.value.trim() } : {}),
        },
      }),
    )
    login.value = next
    settle(next)
  } catch (e) {
    login.value = undefined
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function sendPassword() {
  const id = login.value?.id
  if (!id || busy.value || !password.value) return
  busy.value = true
  error.value = ''
  try {
    const next = await call(
      client['account-logins'][':id'].password.$post({
        param: { id },
        json: { password: password.value },
      }),
    )
    password.value = ''
    login.value = next
    settle(next)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
/** Leave a login that is still running: it is ended on the server too. */
function abandon() {
  stop()
  const current = login.value
  login.value = undefined
  if (current && current.state !== 'done' && current.state !== 'failed')
    call(
      client['account-logins'][':id'].$delete({ param: { id: current.id } }),
    ).catch(() => {})
}
function submit() {
  if (state.value === 'password') sendPassword()
  else if (idle.value) start()
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      login.value = undefined
      error.value = ''
      password.value = ''
      name.value = ''
      personal.value = false
    } else abandon()
  },
)
onBeforeUnmount(abandon)
</script>

<template>
  <SheetDialog
    :open="open"
    :title="title"
    :busy="busy"
    :dirty="!idle"
    form
    wide
    @cancel="emit('cancel')"
    @submit="submit"
  >
    <template v-if="idle">
      <p class="leading-[1.6] m-0 px-4 pt-3 text-15">
        用一个专门的Telegram账号采集频道。登录后它在这个账号的「设备」中显示为midden。
      </p>
      <label class="px-4 pt-3 block">
        <span :class="LABEL">名称（可选）</span>
        <input
          v-model="name"
          :class="FIELD"
          maxlength="100"
          autocomplete="off"
          placeholder="默认用账号的名字"
        />
      </label>
      <label
        v-if="can.admin"
        class="px-4 pt-3 flex gap-3 min-h-12 items-center justify-between"
      >
        <span class="text-15"
          >仅自己使用<small class="text-subtle block text-13"
            >关闭时所有用户的采集都可以用它</small
          ></span
        ><input
          v-model="personal"
          :class="SWITCH"
          type="checkbox"
          role="switch"
          aria-label="仅自己使用"
        />
      </label>
      <p v-else class="own text-subtle leading-[1.5] m-0 px-4 pt-3 text-13">
        只用于你自己的采集。用它采集到的内容，所有用户都能看到。
      </p>
    </template>
    <div
      v-else-if="state === 'starting' || (state === 'qr' && !qr)"
      class="px-4 pt-6 flex gap-3 min-h-40 items-center justify-center text-15"
    >
      <Spinner label="正在连接Telegram" /> 正在连接Telegram…
    </div>
    <template v-else-if="state === 'qr' && qr">
      <div class="px-4 pt-4 flex justify-center">
        <!-- Always dark on white, whatever the theme: a phone reads that. -->
        <svg
          class="qr rounded-xl bg-white size-56 block"
          :viewBox="`0 0 ${qr.size} ${qr.size}`"
          role="img"
          aria-label="登录二维码"
          shape-rendering="crispEdges"
        >
          <path :d="qr.d" fill="#000" />
        </svg>
      </div>
      <ol class="text-subtle leading-[1.7] m-0 pl-9 pr-4 pt-3 text-14">
        <li>在手机上打开这个账号的Telegram</li>
        <li>设置 → 设备 → 连接桌面设备</li>
        <li>扫描上面的二维码（约每30秒更换一次）</li>
      </ol>
    </template>
    <template v-else-if="state === 'password'">
      <label class="px-4 pt-3 block">
        <span :class="LABEL"
          >这个账号开启了两步验证{{
            login?.password_hint ? `，提示：${login.password_hint}` : ''
          }}</span
        >
        <input
          v-model="password"
          :class="FIELD"
          type="password"
          autocomplete="off"
          placeholder="两步验证密码"
          aria-label="两步验证密码"
        />
      </label>
      <p
        v-if="login?.password_wrong && !error"
        class="text-destructive leading-[1.5] m-0 px-4 pt-3 text-14"
        role="alert"
      >
        密码不正确，请再试一次。
      </p>
      <p class="text-subtle leading-[1.5] m-0 px-4 pt-3 text-13">
        密码只用于这一次登录，不会保存。
      </p>
    </template>
    <div
      v-else
      class="px-4 pt-6 flex gap-3 min-h-24 items-center justify-center text-15"
    >
      <Spinner label="正在登录" /> 正在登录…
    </div>
    <p
      v-if="error"
      class="text-destructive leading-[1.5] m-0 px-4 pt-3 text-14"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <button v-if="idle" type="submit" class="action primary" :disabled="busy">
        {{ error ? '重新开始' : '显示二维码' }}
      </button>
      <button
        v-else-if="state === 'password'"
        type="submit"
        class="action primary"
        :disabled="busy || !password"
      >
        登录
      </button>
    </template>
  </SheetDialog>
</template>
