<script setup vapor lang="ts">
import { onMounted, shallowRef } from 'vue'
import { call, client } from '../api'
import { host } from '../host'
import {
  checkInvite,
  defaultPasskeyName,
  joinWithInvite,
  passkeyError,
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
  if (busy.value || !chosen) return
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
  <form class="setup" aria-label="加入Midden" @submit.prevent="join">
    <AppLink class="home" to="/" replace aria-label="首页" title="首页">
      <svg
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path
          d="M3.5 10.5 12 3.5l8.5 7V20a1 1 0 0 1-1 1h-5v-6h-5v6h-5a1 1 0 0 1-1-1Z"
        />
      </svg>
    </AppLink>
    <h1>加入Midden</h1>
    <ListSection v-if="!gone">
      <label class="field">
        <span class="name">昵称</span>
        <input v-model="name" maxlength="32" autocomplete="nickname" />
      </label>
      <label v-if="!initData" class="field">
        <span class="name">通行密钥名称</span>
        <input v-model="passkeyName" maxlength="64" autocomplete="off" />
      </label>
      <button
        type="submit"
        class="action strong"
        :disabled="busy || !name.trim()"
      >
        {{ initData ? '加入' : '创建通行密钥' }}
      </button>
    </ListSection>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.setup {
  width: 100%;
  max-width: 420px;
}
/* In the page's corner, clear of the notch and of Telegram's controls. */
.home {
  position: fixed;
  top: calc(var(--app-inset-top) + 8px);
  left: calc(var(--app-inset-left) + 8px);
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  color: var(--text);
}
@media (hover: hover) {
  .home:hover {
    background: var(--fill);
  }
}
h1 {
  margin: 0 0 22px;
  text-align: center;
  font-size: 24px;
  font-weight: 700;
}
.field {
  display: block;
  padding: 12px 16px 0;
}
.field:last-of-type {
  padding-bottom: 12px;
}
.name {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--subtle);
}
input {
  display: block;
  width: 100%;
  padding: 11px 13px;
  border: 0;
  border-radius: 12px;
  background: var(--fill);
  color: var(--text);
  font-size: 16px;
  line-height: 1.55;
}
.action {
  display: block;
  width: 100%;
  min-height: 52px;
  font-size: 17px;
  text-align: center;
  color: var(--link);
  box-shadow: inset 0 1px 0 var(--separator);
}
.action:disabled {
  color: var(--subtle);
}
.action:active:not(:disabled) {
  background: var(--fill);
}
.strong {
  font-weight: 600;
}
.error {
  margin: 0;
  padding: 0 calc(var(--gutter) + 4px);
  text-align: center;
  font-size: 15px;
  line-height: 1.6;
  color: var(--destructive);
}
</style>
