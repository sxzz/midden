<script setup vapor lang="ts">
import { useClipboard } from '@vueuse/core'
import {
  computed,
  onDeactivated,
  onUnmounted,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'
import { call, client, type TelegramState } from '../api'
import { toast, toastFailure } from '../composables/useToast'
import { inviteLeft } from '../users'
import ConfirmSheet from './ConfirmSheet.vue'
import AppLink from './ui/AppLink.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SheetDialog from './ui/SheetDialog.vue'
import TimeText from './ui/TimeText.vue'

// Telegram among a user's login methods (LoginMethods, which reads it): the
// account bound to them, which signs them in to the Mini App, gets the
// bot's commands and its /login links, and Unbind; or Bind Telegram, a
// one-time link for 10 minutes that the Mini App opens
// (`startapp=b_<token>`). The admin's account is OWNER_TELEGRAM_ID, set on
// the server: shown, with nothing to bind or unbind. Nothing at all
// without a running bot and no account bound.
const props = defineProps<{
  state: TelegramState
  /** Whether it may be unbound: not when it is their last login method. */
  removable: boolean
  /** Read the login methods again, after a change. */
  load: () => Promise<void>
}>()
/** A static row of the section: the account bound, not a button. */
const ACCOUNT =
  'hairline-between min-h-12 flex items-center gap-3 px-inset py-2.75 text-text text-16 [--hairline-start:var(--inset)]'
const busy = shallowRef(false)
const linkOpen = shallowRef(false)
const unbinding = shallowRef(false)
type Link = NonNullable<TelegramState['pending']>
/** The link just made, until the list read again has it. */
const made = shallowRef<Link | null>(null)
const expired = (link: Link) =>
  new Date(link.expires_at).getTime() <= Date.now()
const field = useTemplateRef<HTMLInputElement>('field')

// While the link shows, the binding may happen in Telegram at any moment.
let timer: ReturnType<typeof setInterval> | undefined
const stopPolling = () => clearInterval(timer)
function poll() {
  stopPolling()
  timer = setInterval(() => {
    void props.load()
  }, 3000)
}
onDeactivated(stopPolling)
onUnmounted(stopPolling)

const bound = computed(() => props.state.binding)
const shown = computed(
  () => props.state.owner || !!bound.value || !!props.state.bot,
)
const label = computed(() => {
  const b = bound.value
  if (!b) return ''
  return b.username ? `@${b.username}` : b.name
})
const link = computed(() => made.value ?? props.state.pending)
// The list read again has the link: from then on it alone says whether
// one is still good, so a link the server let expire is not kept here.
watch(
  () => props.state.pending,
  (pending) => {
    if (pending) made.value = null
  },
)
// Bound meanwhile, from the link in Telegram.
watch(bound, (now) => {
  if (!now) return
  made.value = null
  if (!linkOpen.value) return
  closeLink()
  toast('已绑定Telegram')
})
// The link shown ran out: nothing to show, nothing to wait for.
watch(link, (now) => {
  if (!now && linkOpen.value) closeLink()
})
const LOGIN = '在浏览器中登录时，向Bot发送 /login。'
const footnote = computed(() => {
  if (props.state.owner)
    return `由服务器的OWNER_TELEGRAM_ID指定，不能解绑。${LOGIN}`
  if (!bound.value) return undefined
  return props.removable ? LOGIN : `唯一的登录方式，不能解绑。${LOGIN}`
})

async function bind() {
  if (busy.value) return
  // None, or one read a while ago that has run out since: a new one.
  if (!link.value || expired(link.value)) {
    busy.value = true
    try {
      made.value = await call(client['login-methods'].telegram.$post())
    } catch (e) {
      toastFailure(e)
      return
    } finally {
      busy.value = false
    }
  }
  linkOpen.value = true
  poll()
}
function closeLink() {
  linkOpen.value = false
  stopPolling()
}

const { copy: write, copied } = useClipboard()
async function copy(url: string) {
  // Its fallback, execCommand, can throw where it is gone.
  await write(url).catch(() => {})
  if (copied.value) return toast('已复制链接')
  // No clipboard (plain http, some web views): selected, to copy by hand.
  field.value?.select()
  toast('请手动复制链接')
}

async function unbind() {
  if (busy.value) return
  busy.value = true
  try {
    await call(client['login-methods'].telegram.$delete())
    unbinding.value = false
    toast('已解绑Telegram')
  } catch (e) {
    unbinding.value = false
    toastFailure(e)
  } finally {
    // Refused too: what may be removed has changed since it was read.
    await props.load()
    busy.value = false
  }
}
// A static line among the section's rows: its hairline reaches the button
// that follows it.
const ACCOUNT =
  'hairline-between min-h-12 flex items-center gap-3 px-inset py-2.75 text-16 text-text'
</script>

<template>
  <ListSection v-if="shown" title="Telegram" :footnote="footnote">
    <div v-if="state.owner" :class="ACCOUNT">
      <span class="flex-1 min-w-0 wrap-anywhere">管理员账号</span>
      <span class="text-subtle shrink-0 text-15">服务器配置</span>
    </div>
    <template v-else-if="bound">
      <div :class="ACCOUNT">
        <span class="flex-1 min-w-0 wrap-anywhere"
          >{{ label
          }}<small class="text-subtle leading-[1.45] block text-13"
            ><template v-if="bound.username && bound.name"
              >{{ bound.name }} · </template
            >绑定于<TimeText :at="bound.created_at" /></small
        ></span>
      </div>
      <ListButton
        v-if="removable"
        label="解绑"
        variant="destructive"
        :disabled="busy"
        @select="unbinding = true"
      />
    </template>
    <ListButton v-else label="绑定Telegram" :disabled="busy" @select="bind" />
  </ListSection>
  <SheetDialog
    :open="linkOpen && !!link"
    title="绑定Telegram"
    :description="link ? `${inviteLeft(link)}，只能用一次。` : undefined"
    @cancel="closeLink"
  >
    <label v-if="link" class="px-4 pt-3 block">
      <span class="sr-only">绑定链接</span>
      <input
        ref="field"
        class="text-text leading-[1.55] px-3.25 py-2.75 border-0 rounded-xl bg-fill w-full block [font-family:ui-monospace,SFMono-Regular,Menlo,monospace] text-14"
        :value="link.url"
        readonly
        spellcheck="false"
        autocomplete="off"
        @focus="field?.select()"
      />
    </label>
    <template #actions>
      <AppLink v-if="link" class="action primary" :href="link.url">
        在Telegram中打开
      </AppLink>
      <button v-if="link" type="button" class="action" @click="copy(link.url)">
        复制链接
      </button>
    </template>
  </SheetDialog>
  <ConfirmSheet
    :open="unbinding"
    title="解绑Telegram？"
    :description="`${label}将不能再登录这个Midden，用它登录的其他设备会退出。`"
    confirm-label="解绑"
    :busy="busy"
    @confirm="unbind"
    @cancel="unbinding = false"
  />
</template>
