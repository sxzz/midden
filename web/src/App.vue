<script setup vapor lang="ts">
import { computed, onMounted, onUnmounted, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { guardPages } from './access'
import { call, client, errorText } from './api'
import CollectionLibrary from './components/CollectionLibrary.vue'
import InviteSetup from './components/InviteSetup.vue'
import LinkLogin from './components/LinkLogin.vue'
import PasskeyLogin from './components/PasskeyLogin.vue'
import PasskeySetup from './components/PasskeySetup.vue'
import PublicShare from './components/PublicShare.vue'
import TelegramBind from './components/TelegramBind.vue'
import AppToast from './components/ui/AppToast.vue'
import CollectionSkeleton from './components/ui/CollectionSkeleton.vue'
import { useRetry } from './composables/useRetry'
import { choiceFeedback } from './haptics'
import { host, loadHost, setupHost } from './host'
import { followInternalLink, goBack } from './navigation'
import { loadSession } from './user'
const router = useRouter()
const route = useRoute()
// A public link is read without logging in; the library asks for it only
// once one of its own pages is shown.
const shared = computed(() => !!route.meta.public)
// A /passkey link adds a passkey first, which also signs in; an invite
// registers a viewer, a Telegram bind link binds the Mini App's account
// and a /login link signs this browser in, which sign them in too.
const setup = computed(() => !!route.meta.setup)
const ready = shallowRef(false)
const error = shallowRef('')
const loading = shallowRef(true)
// Outside Telegram there is no initData; the browser logs in instead.
const browserLogin = shallowRef(false)
let cleanup = () => {}
onMounted(() => {
  const stopHost = setupHost(() => goBack(router))
  const follow = (event: MouseEvent) => followInternalLink(router, event)
  document.addEventListener('click', follow)
  document.addEventListener('auxclick', follow)
  document.addEventListener('change', choiceFeedback)
  cleanup = () => {
    stopHost()
    document.removeEventListener('click', follow)
    document.removeEventListener('auxclick', follow)
    document.removeEventListener('change', choiceFeedback)
  }
  let started = false
  watch(
    () => shared.value || setup.value,
    (value) => {
      if (value || started) return
      started = true
      void signIn()
    },
    { immediate: true },
  )
})
/**
 * Signed in: who it is and what they may do (user.ts), their pages only
 * (access.ts), then the library.
 */
async function enter() {
  await loadSession()
  await guardPages(router)
  ready.value = true
}
async function signIn() {
  // Opened on a public link first, the Mini App script is not loaded yet.
  await loadHost()
  try {
    await enter()
  } catch {
    const data = host()?.initData
    if (!data) browserLogin.value = true
    else {
      try {
        await call(client.auth.telegram.$post({ json: { init_data: data } }))
        await enter()
      } catch (e) {
        error.value = errorText(e)
      }
    }
  } finally {
    loading.value = false
  }
}
async function signedIn() {
  browserLogin.value = false
  loading.value = true
  try {
    await enter()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    loading.value = false
  }
}
/** Signing in failed (offline, the server away): try again. */
function retry() {
  error.value = ''
  loading.value = true
  void signIn()
}
useRetry(() => !!error.value && !loading.value, retry)
// The link is used up: leave its address, and the library takes over.
function passkeyAdded() {
  void router.replace('/')
}
onUnmounted(() => cleanup())
</script>

<template>
  <div v-if="shared" class="shell"><PublicShare /></div>
  <main v-else-if="setup" class="gate">
    <InviteSetup
      v-if="route.meta.setup === 'invite'"
      :token="route.hash.slice(1)"
      @done="passkeyAdded"
    />
    <TelegramBind
      v-else-if="route.meta.setup === 'bind'"
      :token="route.hash.slice(1)"
      @done="passkeyAdded"
    />
    <LinkLogin
      v-else-if="route.meta.setup === 'login'"
      :token="route.hash.slice(1)"
      @done="passkeyAdded"
    />
    <PasskeySetup v-else :token="route.hash.slice(1)" @done="passkeyAdded" />
  </main>
  <!-- From 700px the library's rail, column and sidebar sit side by side,
       centred together (CollectionLibrary, layout.ts); a public link's
       column and sidebar the same way. -->
  <div v-else-if="ready" class="shell"><CollectionLibrary /></div>
  <main v-else class="gate">
    <CollectionSkeleton v-if="loading" />
    <PasskeyLogin v-else-if="browserLogin" @done="signedIn" />
    <div v-else class="failed">
      <p role="status">{{ error }}</p>
      <button type="button" @click="retry">重试</button>
    </div>
  </main>
  <AppToast />
</template>

<style scoped>
@container app (width >= 43.75em) {
  .shell {
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }
}
.gate {
  display: grid;
  width: 100%;
  place-items: center;
  min-height: 100dvh;
  padding: calc(var(--app-inset-top) + 32px) 32px
    calc(var(--app-inset-bottom) + 32px);
}
.gate > [aria-busy] {
  width: 100%;
  max-width: 640px;
}
.failed {
  display: grid;
  justify-items: center;
  gap: 16px;
}
.failed button {
  min-height: 36px;
  padding: 0 18px;
  border-radius: 999px;
  color: var(--link);
  background: var(--fill);
  font-size: 15px;
}
.gate p {
  margin: 0;
  max-width: 320px;
  text-align: center;
  font-size: 15px;
  line-height: 1.7;
  color: var(--subtle);
}
</style>
