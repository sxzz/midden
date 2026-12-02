<script setup vapor lang="ts">
import { computed, shallowRef, useId, watch } from 'vue'
import {
  DEFAULT_EXPIRY_MS,
  expiryPresets,
  fromLocalInput,
  localInput,
  permissionLabels,
  type TokenForm,
} from '../tokens'
import { can } from '../user'
import SheetDialog from './ui/SheetDialog.vue'
import type { ApiToken } from '../api'

// Making a token, or editing one: its name and expiry (a time, or never);
// a new one also gets its permission, which stays.
const props = defineProps<{
  open: boolean
  /** The token edited; making a new one without it. */
  token?: ApiToken
  busy?: boolean
  error?: string
}>()
const FIELD = 'block m-0 min-w-0 border-0 px-4 pt-3 pb-0'
const NAME = 'block float-left w-full p-0 mb-1.5 text-13 text-subtle'
const INPUT =
  'block w-full border-0 rounded-xl bg-fill px-3.25 py-2.75 text-16 text-text leading-[1.55] placeholder:text-subtle disabled:text-subtle'
const emit = defineEmits<{ submit: [form: TokenForm]; cancel: [] }>()
const formId = useId()
const label = shallowRef('')
const permission = shallowRef<ApiToken['permission']>('ro')
const expires = shallowRef('')
const never = shallowRef(false)
const problem = shallowRef('')
watch(
  () => props.open,
  (open) => {
    if (!open) return
    const token = props.token
    label.value = token?.label ?? ''
    permission.value = token?.permission ?? 'ro'
    never.value = !!token && !token.expires_at
    expires.value = localInput(
      token?.expires_at
        ? Date.parse(token.expires_at)
        : Date.now() + DEFAULT_EXPIRY_MS,
    )
    problem.value = ''
    initial = snapshot()
  },
)
/** The form as it opened, to tell unsaved edits. */
let initial = ''
const snapshot = () =>
  JSON.stringify([label.value, permission.value, expires.value, never.value])
const dirty = computed(() => props.open && snapshot() !== initial)
function preset(ms: number) {
  never.value = false
  expires.value = localInput(Date.now() + ms)
}
function submit() {
  const name = label.value.trim()
  if (!name || props.busy) return
  const at = never.value ? null : fromLocalInput(expires.value)
  if (at === undefined) {
    problem.value = '请选择过期时间'
    return
  }
  if (at !== null && Date.parse(at) <= Date.now()) {
    problem.value = '过期时间必须晚于现在'
    return
  }
  problem.value = ''
  emit('submit', { label: name, permission: permission.value, expires_at: at })
}
</script>

<template>
  <SheetDialog
    :open="open"
    :error="error"
    :title="token ? '编辑令牌' : '创建令牌'"
    :busy="busy"
    :dirty="dirty"
    form
    wide
    @cancel="emit('cancel')"
    @submit="submit"
  >
    <label :class="FIELD">
      <span :class="NAME">名称</span>
      <input
        v-model="label"
        :class="INPUT"
        maxlength="64"
        autocomplete="off"
        placeholder="名称"
        enterkeyhint="done"
      />
    </label>
    <!-- A viewer's tokens only read, and only the agent API. -->
    <div v-if="!token && !can.admin" :class="FIELD">
      <span :class="NAME">权限</span>
      <p class="leading-[1.5] m-0 clear-both text-15">
        只读，只能用于Agent API
      </p>
    </div>
    <fieldset v-else-if="!token" :class="FIELD">
      <legend :class="NAME">权限</legend>
      <div class="p-0.5 rounded-xl bg-fill flex gap-0.5 clear-both">
        <label
          v-for="(text, value) in permissionLabels"
          :key="value"
          class="py-2 text-center rounded-2.5 flex-1 cursor-pointer text-15 has-[input:focus-visible]:(outline-2 outline-link outline-solid)"
          :class="{ 'bg-card font-semibold': permission === value }"
        >
          <input
            v-model="permission"
            class="opacity-0 pointer-events-none absolute"
            type="radio"
            :value="value"
          />
          {{ text }}
        </label>
      </div>
    </fieldset>
    <div :class="FIELD">
      <label :class="NAME" :for="`${formId}-expires`">过期时间</label>
      <input
        :id="`${formId}-expires`"
        v-model="expires"
        :class="INPUT"
        type="datetime-local"
        :disabled="never"
        aria-label="过期时间"
      />
      <div class="mt-2 flex flex-wrap gap-2 items-center">
        <button
          v-for="p in expiryPresets"
          :key="p.label"
          type="button"
          class="text-link px-2.5 py-1.25 rounded-full bg-fill text-14"
          @click="preset(p.ms)"
        >
          {{ p.label }}
        </button>
        <label class="ml-auto flex gap-1.5 items-center text-15">
          <input v-model="never" type="checkbox" />
          永不过期
        </label>
      </div>
    </div>
    <p
      v-if="problem || error"
      class="text-destructive leading-[1.5] m-0 px-4 pt-3 text-14"
      role="alert"
    >
      {{ problem || error }}
    </p>
    <template #actions>
      <button
        type="submit"
        class="action primary"
        :disabled="busy || !label.trim()"
      >
        {{ token ? '保存' : '创建' }}
      </button>
    </template>
  </SheetDialog>
</template>
