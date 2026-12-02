<script setup vapor lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from 'vue'
import { call, client } from '../api'
import { toastFailure } from '../composables/useToast'
import { host } from '../host'
import { can, type PlatformUser } from '../user'
import NicknameSheet from './NicknameSheet.vue'
import AppLink from './ui/AppLink.vue'
// The foot of the rail: who is signed in to Midden (see user.ts), with a
// menu of what concerns the whole instance.
const props = defineProps<{ user: PlatformUser }>()
const ITEM = 'block w-full px-4 py-3 text-left text-15 font-semibold pressable'
const initial = computed(() => props.user.name.slice(0, 1).toUpperCase())
// Inside Telegram the Mini App signs in again on every open; only a browser
// session is worth ending by hand.
const browser = !host()?.initData
const menu = shallowRef(false)
const busy = shallowRef(false)
const naming = shallowRef(false)
function rename() {
  menu.value = false
  naming.value = true
}
async function logout() {
  busy.value = true
  try {
    await call(client.session.$delete())
    location.reload()
  } catch (e) {
    toastFailure(e)
    busy.value = false
  }
}
function outside(event: Event) {
  if (
    menu.value &&
    event.target instanceof Element &&
    !event.target.closest('.who')
  )
    menu.value = false
}
function escape(event: KeyboardEvent) {
  if (event.key === 'Escape') menu.value = false
}
onMounted(() => {
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', escape)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', escape)
})
</script>

<template>
  <div class="who mt-auto relative">
    <button
      type="button"
      class="p-2.5 rounded-full pressable flex gap-3 [transition:background_120ms_ease] items-center xl:(text-left w-full) motion-reduce:transition-none"
      :aria-expanded="menu"
      aria-haspopup="menu"
      aria-label="账号菜单"
      :title="user.name"
      @click="menu = !menu"
    >
      <span
        class="avatar font-semibold rounded-full bg-fill flex-none grid size-10 place-items-center text-17"
        aria-hidden="true"
        >{{ initial }}</span
      >
      <!-- The name shows with the rail's labels, from 1280px (layout.ts). -->
      <span class="lines leading-[1.3] flex-col min-w-0 hidden xl:flex">
        <span class="account-name font-bold truncate text-15">{{
          user.name
        }}</span>
        <span class="account-meta text-subtle truncate text-14">{{
          user.detail
        }}</span>
      </span>
    </button>
    <div
      v-if="menu"
      class="py-1.5 rounded-2xl bg-card w-60 shadow-[0_0_0_1px_var(--separator),0_0.5rem_1.75rem_rgba(0,0,0,0.2)] bottom-[calc(100%+0.5rem)] left-0 absolute z-30"
      role="menu"
    >
      <p
        class="text-subtle m-0 px-4 pb-2.5 pt-2 truncate shadow-[inset_0_-1px_0_var(--separator)] text-13"
      >
        {{ user.name }} · {{ user.detail }}
      </p>
      <button
        type="button"
        :class="[ITEM, 'text-text']"
        role="menuitem"
        @click="rename"
      >
        修改昵称
      </button>
      <template v-if="can.admin">
        <AppLink
          :class="[ITEM, 'text-text']"
          role="menuitem"
          :to="{ name: 'settings-section', params: { section: 'admin' } }"
          @navigate="menu = false"
          >管理员面板</AppLink
        >
        <AppLink
          :class="[ITEM, 'text-text']"
          role="menuitem"
          :to="{
            name: 'settings-entry',
            params: { section: 'admin', entry: 'users' },
          }"
          @navigate="menu = false"
          >用户</AppLink
        >
      </template>
      <button
        v-if="browser"
        type="button"
        :class="[ITEM, 'text-destructive']"
        role="menuitem"
        :disabled="busy"
        @click="logout"
      >
        退出登录
      </button>
    </div>
    <NicknameSheet :open="naming" @done="naming = false" />
  </div>
</template>
