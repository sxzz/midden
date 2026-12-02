<script setup vapor lang="ts">
import { onMounted, shallowRef } from 'vue'
import { call, client } from '../api'
import { host } from '../host'
import {
  checkInvite,
  defaultPasskeyName,
  joinWithInvite,
  passkeyError,
  passkeysUnavailable,
} from '../passkey'
import AppLink from './ui/AppLink.vue'
import ListSection from './ui/ListSection.vue'
// An invite's link (`/invite#<token>`, the token from the fragment): a
// nickname of their own and a passkey make a viewer, who is then signed
// in. Opened in Telegram (the Mini App link, `startapp=i_<token>`), the
// nickname alone: the Telegram account opening it is bound to the new
// viewer and signs them in, a passkey they may add later. The invite's
// label is the admin's note, never shown here. A used link shows as any
// dead one, except to the user it made, who goes home; Home is there in
// every state.
const props = defineProps<{ token: string }>()
const emit = defineEmits<{ done: [] }>()
const initData = host()?.initData
const name = shallowRef(
  (initData && host()?.initDataUnsafe?.user?.first_name?.slice(0, 32)) || '',
)
const passkeyName = shallowRef(defaultPasskeyName())
const busy = shallowRef(true)
// In Telegram the account joins, so only the browser needs a passkey.
const unavailable = initData ? '' : passkeysUnavailable()
const error = shallowRef('')
/** The invite is no longer good: nothing to fill in. */
const gone = shallowRef(false)
onMounted(async () => {
  try {
    // Their own invite, used already: nothing to join, they go home.
    if (await checkInvite(props.token, initData)) emit('done')
  } catch (e) {
    error.value = passkeyError(e)
    gone.value = true
  } finally {
    busy.value = false
  }
})
async function join() {
  const chosen = name.value.trim()
  if (busy.value || !chosen || unavailable) return
  busy.value = true
  error.value = ''
  try {
    if (initData)
      await call(
        client.auth.invite.telegram.$post({
          json: { token: props.token, name: chosen, init_data: initData },
        }),
      )
    else
      await joinWithInvite(
        props.token,
        chosen,
        passkeyName.value.trim() || defaultPasskeyName(),
      )
    emit('done')
  } catch (e) {
    error.value = passkeyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="max-w-105 w-full" aria-label="加入Midden" @submit.prevent="join">
    <!-- In the page's corner, clear of the notch and of Telegram's controls. -->
    <AppLink
      class="text-text rounded-full grid size-11 left-[calc(var(--app-inset-left)+0.5rem)] top-[calc(var(--app-inset-top)+0.5rem)] place-items-center fixed hover:bg-fill"
      to="/"
      replace
      aria-label="首页"
      title="首页"
    >
      <span class="i-lucide-house size-5.5" aria-hidden="true" />
    </AppLink>
    <h1 class="login-title">加入Midden</h1>
    <ListSection
      v-if="!gone"
      :footnote="unavailable ? `${unavailable}。` : undefined"
    >
      <label class="px-4 pt-3 block" :class="{ 'pb-3': initData }">
        <span class="text-subtle mb-1.5 block text-13">昵称</span>
        <input
          v-model="name"
          class="login-input"
          maxlength="32"
          autocomplete="nickname"
        />
      </label>
      <label v-if="!initData" class="px-4 pb-3 pt-3 block">
        <span class="text-subtle mb-1.5 block text-13">通行密钥名称</span>
        <input
          v-model="passkeyName"
          class="login-input"
          maxlength="64"
          autocomplete="off"
        />
      </label>
      <button
        type="submit"
        class="login-action font-semibold block shadow-[inset_0_1px_0_var(--separator)]"
        :disabled="busy || !name.trim() || !!unavailable"
      >
        {{ initData ? '加入' : '创建通行密钥' }}
      </button>
    </ListSection>
    <p v-if="error" class="login-error" role="alert">{{ error }}</p>
  </form>
</template>
