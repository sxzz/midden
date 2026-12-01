<script setup vapor lang="ts">
import { onMounted, shallowRef } from 'vue'
import { call, client, errorText, type SessionInfo } from '../api'
import { signInWithLink } from '../passkey'
import ListSection from './ui/ListSection.vue'
// A /login link from the bot (`/login#<token>`, the token from the
// fragment): signs this browser in as whoever asked the bot for it. A
// press, not on opening: the link is good once, and Telegram may show it in
// its own browser first, which would spend it there.
//
// An address with no token in it has nothing to sign in with: it goes home.
// Where someone is signed in already, the link may be another account's
// (only using it would tell), so the page says who is signed in and asks
// before switching; the server ends the session it replaces.
const props = defineProps<{ token: string }>()
const emit = defineEmits<{ done: [] }>()
const TOKEN = /^[\w-]{43}$/
/** Who is signed in here: unknown until asked, `null` for nobody. */
const current = shallowRef<{ name?: string } | null>()
const busy = shallowRef(true)
const error = shallowRef('')
onMounted(async () => {
  if (!TOKEN.test(props.token)) {
    emit('done')
    return
  }
  try {
    // A development server answers its stand-in session with nothing.
    const info: Partial<SessionInfo> | undefined = await call(
      client.session.$get(),
    )
    current.value = { name: info?.user?.name }
  } catch {
    current.value = null
  } finally {
    busy.value = false
  }
})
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
    <template v-if="current">
      <p class="note">
        {{
          current.name ? `已以「${current.name}」登录。` : '已登录。'
        }}这个链接登录的是在Telegram中索取它的账号，可能不是当前账号；切换后，当前的登录会退出。
      </p>
      <ListSection>
        <button
          type="button"
          class="action strong"
          :disabled="busy"
          @click="signIn"
        >
          切换登录
        </button>
        <button
          type="button"
          class="action"
          :disabled="busy"
          @click="emit('done')"
        >
          留在当前账号
        </button>
      </ListSection>
    </template>
    <ListSection v-else footnote="链接只能用一次：在要登录的浏览器中打开它。">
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
.note {
  margin: 0 0 16px;
  padding: 0 calc(var(--gutter) + 4px);
  text-align: center;
  font-size: 15px;
  line-height: 1.6;
  color: var(--subtle);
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
