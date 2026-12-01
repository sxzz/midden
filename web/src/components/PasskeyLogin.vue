<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { passkeyError, signInWithPasskey } from '../passkey'
import ListSection from './ui/ListSection.vue'
const emit = defineEmits<{ done: [] }>()
const busy = shallowRef(false)
const error = shallowRef('')
// Telegram signs a browser in by a link its bot gives (/login): the page
// only says how, since nothing here knows whether this visitor has one.
const telegram = shallowRef(false)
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
        telegram
          ? '在Telegram中向这个Midden的Bot发送 /login，再打开它回复的链接。'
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
      <button
        type="button"
        class="action"
        :aria-expanded="telegram"
        @click="telegram = !telegram"
      >
        使用Telegram登录
      </button>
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
