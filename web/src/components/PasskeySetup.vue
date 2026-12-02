<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import {
  createPasskey,
  defaultPasskeyName,
  passkeyError,
  passkeysUnavailable,
} from '../passkey'
import ListSection from './ui/ListSection.vue'
// The /passkey link's token, from the address's fragment.
const props = defineProps<{ token: string }>()
const emit = defineEmits<{ done: [] }>()
const name = shallowRef(defaultPasskeyName())
const busy = shallowRef(false)
const error = shallowRef('')
const unavailable = passkeysUnavailable()
async function create() {
  if (busy.value || unavailable) return
  busy.value = true
  error.value = ''
  try {
    await createPasskey(name.value.trim() || defaultPasskeyName(), props.token)
    emit('done')
  } catch (e) {
    error.value = passkeyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form
    class="max-w-105 w-full"
    aria-label="添加通行密钥"
    @submit.prevent="create"
  >
    <h1 class="login-title">添加通行密钥</h1>
    <ListSection
      title="名称"
      :footnote="unavailable ? `${unavailable}。` : undefined"
    >
      <label class="px-4 py-3 block">
        <span class="sr-only">名称</span>
        <input
          v-model="name"
          class="login-input"
          maxlength="64"
          autocomplete="off"
        />
      </label>
      <button
        type="submit"
        class="login-action font-semibold block shadow-[inset_0_1px_0_var(--separator)]"
        :disabled="busy || !!unavailable"
      >
        创建通行密钥
      </button>
    </ListSection>
    <p v-if="error" class="login-error" role="alert">{{ error }}</p>
  </form>
</template>
