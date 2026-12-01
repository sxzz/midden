<script setup vapor lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { call, client } from '../api'
import { passkeyError, signInWithPasskey } from '../passkey'
import ListSection from './ui/ListSection.vue'
const emit = defineEmits<{ done: [] }>()
const busy = shallowRef(false)
const error = shallowRef('')
// Telegram signs a browser in by a link its bot gives (/login). The server
// names its bot to anyone (`GET /v1/auth/telegram`): the link opens it with
// Start, which sends `/start login`. Without a bot, or while that is not
// known, there is no Telegram option at all.
const bot = shallowRef<string>()
const telegramLink = computed(
  () =>
    bot.value && `https://t.me/${encodeURIComponent(bot.value)}?start=login`,
)
/** The link was followed: what to do there shows under the buttons. */
const asked = shallowRef(false)
onMounted(async () => {
  try {
    bot.value = (await call(client.auth.telegram.$get())).bot ?? undefined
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
  <section class="login" aria-label="登录">
    <h1>Midden</h1>
    <ListSection
      :footnote="
        asked && telegramLink
          ? '在Telegram中点「开始」，再打开Bot回复的链接。'
          : undefined
      "
    >
      <button
        type="button"
        class="action strong"
        :disabled="busy"
        @click="signIn"
      >
        使用通行密钥登录
      </button>
      <a
        v-if="telegramLink"
        class="action"
        :href="telegramLink"
        target="_blank"
        rel="noopener noreferrer"
        @click="asked = true"
      >
        使用Telegram登录
      </a>
    </ListSection>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.login {
  width: 100%;
  max-width: 420px;
}
h1 {
  margin: 0 0 22px;
  text-align: center;
  font-size: 24px;
  font-weight: 700;
}
.action {
  display: block;
  width: 100%;
  min-height: 52px;
  font-size: 17px;
  text-align: center;
  color: var(--link);
}
.action + .action {
  box-shadow: inset 0 1px 0 var(--separator);
}
a.action {
  display: grid;
  place-items: center;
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
