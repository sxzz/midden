<script setup vapor lang="ts">
import { shallowRef, watch } from 'vue'
import {
  call,
  client,
  errorText,
  type ApiToken,
  type ApiTokenUsage,
} from '../api'
import { useNow } from '../composables/useNow'
import { expiryAfter, permissionLabels } from '../tokens'
import SheetDialog from './ui/SheetDialog.vue'
import TimeText from './ui/TimeText.vue'
import UsageBars from './UsageBars.vue'

// One token: what it is, its requests over 30 days by day and endpoint,
// and what can be done with it.
const props = defineProps<{ open: boolean; token?: ApiToken }>()
const FACT = 'flex gap-3 py-1.5 text-15'
const TERM = 'w-[5em] shrink-0 text-subtle'
const emit = defineEmits<{
  edit: []
  roll: []
  revoke: []
  close: []
}>()
const usage = shallowRef<ApiTokenUsage>()
const error = shallowRef('')
const now = useNow()
watch(
  () => props.open,
  async (open) => {
    if (!open) return
    usage.value = undefined
    error.value = ''
    const id = props.token?.id
    if (!id) return
    try {
      usage.value = await call(
        client.tokens[':id'].usage.$get({ param: { id } }),
      )
    } catch (e) {
      error.value = errorText(e)
    }
  },
)
</script>

<template>
  <SheetDialog
    :open="open && !!token"
    :error="error"
    :title="token?.label ?? ''"
    @cancel="emit('close')"
  >
    <template v-if="token">
      <dl class="mx-4 mb-0 mt-2">
        <div :class="FACT">
          <dt :class="TERM">权限</dt>
          <dd class="m-0 min-w-0">{{ permissionLabels[token.permission] }}</dd>
        </div>
        <div :class="FACT">
          <dt :class="TERM">创建于</dt>
          <dd class="m-0 min-w-0">
            <TimeText :at="token.created_at" form="long" />
          </dd>
        </div>
        <div :class="FACT">
          <dt :class="TERM">过期</dt>
          <dd
            class="m-0 min-w-0"
            :class="{ 'text-destructive': token.expired }"
          >
            <TimeText :at="token.expires_at" form="long" />{{
              expiryAfter(token, +now)
            }}
          </dd>
        </div>
        <div :class="FACT">
          <dt :class="TERM">最近使用于</dt>
          <dd class="m-0 min-w-0">
            <TimeText
              v-if="token.last_used_at"
              :at="token.last_used_at"
              form="long"
            /><template v-else>未使用</template>
          </dd>
        </div>
      </dl>
      <div class="px-4 pt-2 [&_svg]:(h-14 w-full)">
        <p class="text-subtle mb-2 mt-0 text-15">
          最近30天{{ token.usage.total }}次
        </p>
        <UsageBars :days="token.usage.days" :width="300" :height="56" />
        <p v-if="error" class="text-destructive mb-0 mt-2 text-14" role="alert">
          {{ error }}
        </p>
        <ol
          v-else-if="usage?.endpoints.length"
          class="mb-0 mt-2.5 p-0 list-none text-14"
        >
          <li
            v-for="e in usage.endpoints"
            :key="e.endpoint"
            class="py-1 flex gap-3 justify-between"
          >
            <code
              class="font-[ui-monospace,SFMono-Regular,Menlo,monospace] [overflow-wrap:anywhere] text-13"
              >{{ e.endpoint }}</code><span class="text-subtle shrink-0">{{
              e.count
            }}</span>
          </li>
        </ol>
      </div>
    </template>
    <template #actions>
      <button type="button" class="action" @click="emit('edit')">
        编辑名称和过期时间
      </button>
      <button type="button" class="action" @click="emit('roll')">
        轮换令牌
      </button>
      <button type="button" class="action destructive" @click="emit('revoke')">
        撤销令牌
      </button>
    </template>
  </SheetDialog>
</template>
