<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { errorText } from '../api'
import { signInWithLink } from '../passkey'
import ListSection from './ui/ListSection.vue'
// A /login link from the bot (`/login#<token>`, the token from the
// fragment): signs this browser in as whoever asked the bot for it. A
// press, not on opening: the link is good once, and Telegram may show it in
// its own browser first, which would spend it there.
const props = defineProps<{ token: string }>()
const emit = defineEmits<{ done: [] }>()
const busy = shallowRef(false)
const error = shallowRef('')
async function signIn() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await signInWithLink(props.token)
    emit('done')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="login" aria-label="登录Midden">
    <h1>登录Midden</h1>
    <ListSection footnote="链接只能用一次：在要登录的浏览器中打开它。">
      <button
        type="button"
        class="action strong"
        :disabled="busy"
        @click="signIn"
      >
        在这个浏览器中登录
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
