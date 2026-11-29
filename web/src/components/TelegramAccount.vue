<script setup vapor lang="ts">
import { useClipboard } from '@vueuse/core'
import { computed, onUnmounted, shallowRef, useTemplateRef } from 'vue'
import { call, client, errorText, type TelegramState } from '../api'
import { onShown } from '../composables/useShown'
import { toast } from '../composables/useToast'
import { inviteLeft } from '../users'
import ConfirmSheet from './ConfirmSheet.vue'
import AppLink from './ui/AppLink.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SheetDialog from './ui/SheetDialog.vue'

// 设置 → 账号 → Telegram, a viewer's: the Telegram account bound to them,
// which signs them in to the Mini App and gets the bot's commands, and
// 解绑; or 绑定Telegram, a one-time link for 10 minutes that the Mini App
// opens (`startapp=b_<token>`). The admin's account is OWNER_TELEGRAM_ID:
// nothing here. Nothing either without a running bot.
const state = shallowRef<TelegramState>()
const busy = shallowRef(false)
const linkOpen = shallowRef(false)
const unbinding = shallowRef(false)
const field = useTemplateRef<HTMLInputElement>('field')

async function load() {
  try {
    const next = await call(client.telegram.$get())
    // Bound meanwhile, from the link in Telegram.
    if (linkOpen.value && next.binding) {
      linkOpen.value = false
      toast('已绑定Telegram')
    }
    state.value = next
  } catch {
    // Shown as it was; read again when shown again.
  }
}
// While the link shows, the binding may happen in Telegram at any moment.
let timer: ReturnType<typeof setInterval> | undefined
const stopPolling = () => clearInterval(timer)
function poll() {
  stopPolling()
  timer = setInterval(() => {
    void load()
  }, 3000)
}
onShown(load, stopPolling)
onUnmounted(stopPolling)

const bound = computed(() => state.value?.binding)
const shown = computed(() => !!bound.value || !!state.value?.bot)
const label = computed(() => {
  const b = bound.value
  if (!b) return ''
  return b.username ? `@${b.username}` : b.name
})
const link = computed(() => state.value?.pending)

async function bind() {
  if (busy.value) return
  if (!link.value) {
    busy.value = true
    try {
      const made = await call(client.telegram.bind.$post())
      state.value = { ...state.value!, pending: made }
    } catch (e) {
      toast(errorText(e))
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
    await call(client.telegram.$delete())
    unbinding.value = false
    toast('已解绑Telegram')
    await load()
  } catch (e) {
    unbinding.value = false
    toast(errorText(e))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ListSection v-if="shown" title="Telegram">
    <template v-if="bound">
      <div class="account">
        <span class="name">{{ label }}</span>
        <span v-if="bound.username && bound.name" class="value">{{
          bound.name
        }}</span>
      </div>
      <ListButton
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
    cancel-label="完成"
    @cancel="closeLink"
  >
    <label v-if="link" class="field">
      <span class="visually-hidden">绑定链接</span>
      <input
        ref="field"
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
    :description="`${label}将不能登录Mini App。`"
    confirm-label="解绑"
    :busy="busy"
    @confirm="unbind"
    @cancel="unbinding = false"
  />
</template>

<style scoped>
.account {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 11px var(--inset);
  font-size: 16px;
  color: var(--text);
}
.account + :deep(.row)::before {
  content: '';
  position: absolute;
  inset: 0 0 auto var(--inset);
  height: 1px;
  background: var(--separator);
}
.name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.value {
  flex-shrink: 0;
  color: var(--subtle);
  font-size: 15px;
}
.field {
  display: block;
  padding: 12px 16px 0;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
input {
  display: block;
  width: 100%;
  padding: 11px 13px;
  border: 0;
  border-radius: 12px;
  background: var(--fill);
  color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 14px;
  line-height: 1.55;
}
</style>
