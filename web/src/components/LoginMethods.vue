<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { call, client, errorText, type LoginMethods } from '../api'
import { useRetry } from '../composables/useRetry'
import { onShown } from '../composables/useShown'
import PasskeyList from './PasskeyList.vue'
import TelegramAccount from './TelegramAccount.vue'
import ListButton from './ui/ListButton.vue'
import ListSection from './ui/ListSection.vue'
import SkeletonRows from './ui/SkeletonRows.vue'

// Settings -> Login Methods: everything that signs this user in, read as
// one list (`GET /v1/login-methods`): their passkeys, and their Telegram
// account. The server says what may be removed (`can`): never the last
// one, which each group then says instead of offering it.
const methods = shallowRef<LoginMethods>()
const error = shallowRef('')

async function load() {
  try {
    methods.value = await call(client['login-methods'].$get())
    error.value = ''
  } catch (e) {
    error.value = errorText(e)
  }
}
onShown(load)
// Not read: read again when it may work now.
useRetry(() => !!error.value && !methods.value, load)
</script>

<template>
  <SkeletonRows
    v-if="!methods && !error"
    title
    :rows="2"
    hint
    label="正在读取登录方式"
  />
  <ListSection v-if="!methods && error">
    <p class="banner" role="alert">{{ error }}</p>
    <ListButton label="重试" @select="load" />
  </ListSection>
  <template v-if="methods">
    <PasskeyList
      :items="methods.passkeys"
      :removable="methods.can.remove_passkey"
      :load="load"
    />
    <TelegramAccount
      :state="methods.telegram"
      :removable="methods.can.unbind_telegram"
      :load="load"
    />
  </template>
</template>

<style scoped>
.banner {
  margin: 0;
  padding: 14px var(--inset);
  font-size: 15px;
  line-height: 1.5;
}
</style>
