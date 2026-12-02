<script setup vapor lang="ts">
import { shallowRef, watch } from 'vue'
import { can } from '../user'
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
const SWITCH =
  'relative h-7 w-11.5 flex-none cursor-pointer appearance-none rounded-3.5 bg-fill m-0 [transition:background_160ms_ease] checked:bg-link disabled:(cursor-default opacity-50) after:(content-empty absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] [transition:transform_160ms_ease]) checked:after:translate-x-4.5 motion-reduce:(transition-none after:transition-none)'
const emit = defineEmits<{
  /** `personal`: for the captures of whoever adds it alone. */
  submit: [credential: string, name: string, personal: boolean]
  cancel: []
}>()
const credential = shallowRef('')
const label = shallowRef('')
const personal = shallowRef(false)
watch(
  () => props.open,
  (open) => {
    if (open) {
      credential.value = ''
      label.value = ''
      personal.value = false
    }
  },
)
function submit() {
  const value = credential.value.trim()
  if (value && !props.busy)
    emit('submit', value, label.value.trim(), personal.value || !can.admin)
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
    <!-- Shared accounts are the admin's to add (Q119): anyone else's is
         their own. -->
    <label
      v-if="can.admin"
      class="px-4 pt-3 flex gap-3 min-h-12 items-center justify-between"
    >
      <span class="text-15"
        >仅自己使用<small class="text-subtle block text-13"
          >关闭时所有用户的采集都可以用它</small
        ></span
      ><input
        v-model="personal"
        :class="SWITCH"
        type="checkbox"
        role="switch"
        aria-label="仅自己使用"
      />
    </label>
    <p v-else class="own text-subtle leading-[1.5] m-0 px-4 pt-3 text-13">
      只用于你自己的采集。用它采集到的内容，所有用户都能看到。
    </p>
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
