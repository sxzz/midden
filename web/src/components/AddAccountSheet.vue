<script setup vapor lang="ts">
import { shallowRef, watch } from 'vue'
import SheetDialog from './ui/SheetDialog.vue'
const props = defineProps<{
  open: boolean
  /** Platform display name, such as X. */
  name: string
  help?: string
  busy?: boolean
  error?: string
}>()
const LABEL = 'block mb-2 text-13 font-semibold text-subtle'
const emit = defineEmits<{
  submit: [credential: string, name: string]
  cancel: []
}>()
const credential = shallowRef('')
const label = shallowRef('')
watch(
  () => props.open,
  (open) => {
    if (open) {
      credential.value = ''
      label.value = ''
    }
  },
)
function submit() {
  const value = credential.value.trim()
  if (value && !props.busy) emit('submit', value, label.value.trim())
}
</script>

<template>
  <SheetDialog
    :open="open"
    :error="error"
    :title="`添加 ${name} 账号`"
    :description="help"
    :busy="busy"
    :dirty="!!(credential.trim() || label.trim())"
    form
    wide
    @cancel="emit('cancel')"
    @submit="submit"
  >
    <label class="px-4 pt-3 block">
      <span :class="LABEL">凭据</span>
      <textarea
        v-model="credential"
        class="leading-[1.55] font-[ui-monospace,SFMono-Regular,Menlo,monospace] px-3.25 py-2.75 border-0 rounded-xl bg-fill min-h-[5.125rem] w-full block resize-y break-all text-14 placeholder:text-subtle"
        rows="3"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        placeholder="粘贴凭据"
      />
    </label>
    <label class="px-4 pt-3 block">
      <span :class="LABEL">名称（可选）</span>
      <input
        v-model="label"
        class="leading-[1.55] px-3.25 py-2.75 border-0 rounded-xl bg-fill w-full block placeholder:text-subtle"
        maxlength="100"
        autocomplete="off"
        placeholder="用于区分多个账号"
      />
    </label>
    <p
      v-if="error"
      class="text-destructive leading-[1.5] m-0 px-4 pt-3 text-14"
      role="alert"
    >
      {{ error }}
    </p>
    <template #actions>
      <button
        type="submit"
        class="action primary"
        :disabled="busy || !credential.trim()"
      >
        {{ busy ? '正在验证…' : '验证并添加' }}
      </button>
    </template>
  </SheetDialog>
</template>
