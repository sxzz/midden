<script setup vapor lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { call, client } from '../api'
import {
  passkeyError,
  passkeysUnavailable,
  signInWithPasskey,
} from '../passkey'
import { telegramLoginLink } from '../telegram-login'
import ListSection from './ui/ListSection.vue'
const emit = defineEmits<{ done: [] }>()
const busy = shallowRef(false)
const error = shallowRef('')
// Where passkeys can't work the button says so rather than failing.
const unavailable = passkeysUnavailable()
// Telegram signs a browser in by a link its bot gives (/login). The server
// names its bot to anyone (`GET /v1/auth/telegram`): the link opens it with
// Start, which sends `/start login_<id>`, the id naming this page's origin,
// so the bot answers with the link for this domain alone. Without a bot,
// or while that is not known, there is no Telegram option at all.
const telegramLink = shallowRef<string>()
/** The link was followed: what to do there shows under the buttons. */
const asked = shallowRef(false)
const footnote = computed(
  () =>
    [
      unavailable && `${unavailable}。`,
      asked.value &&
        telegramLink.value &&
        '在Telegram中点「开始」，再打开Bot回复的链接。',
    ]
      .filter(Boolean)
      .join('') || undefined,
)
onMounted(async () => {
  try {
    const { bot } = await call(client.auth.telegram.$get())
    if (bot) telegramLink.value = await telegramLoginLink(bot)
  } catch {
    // Not offered; the passkey still signs in.
  }
})
async function signIn() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await signInWithPasskey()
    emit('done')
  } catch (e) {
    error.value = passkeyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="max-w-105 w-full" aria-label="登录">
    <h1 class="login-title">Midden</h1>
    <ListSection :footnote="footnote">
      <button
        type="button"
        class="login-action font-semibold hairline-between block"
        :disabled="busy || !!unavailable"
        @click="signIn"
      >
        使用通行密钥登录
      </button>
      <a
        v-if="telegramLink"
        class="login-action hairline-between grid place-items-center"
        :href="telegramLink"
        target="_blank"
        rel="noopener noreferrer"
        @click="asked = true"
      >
        使用Telegram登录
      </a>
    </ListSection>
    <p v-if="error" class="login-error" role="alert">{{ error }}</p>
  </section>
</template>
