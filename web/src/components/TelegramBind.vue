<script setup vapor lang="ts">
import { onMounted, shallowRef } from 'vue'
import { call, client, errorText } from '../api'
import { toast } from '../composables/useToast'
import { host } from '../host'
import Spinner from './ui/Spinner.vue'
// A viewer's bind link (`/bind#<token>`), which the Mini App opens from
// `startapp=b_<token>`: the Telegram account opening it is bound to them
// and signed in as them, in one step. Made in Settings -> Login Methods.
const props = defineProps<{ token: string }>()
const emit = defineEmits<{ done: [] }>()
const error = shallowRef('')
onMounted(async () => {
  const initData = host()?.initData
  if (!initData) {
    error.value = '请在Telegram中打开'
    return
  }
  try {
    await call(
      client.auth.telegram.bind.$post({
        json: { token: props.token, init_data: initData },
      }),
    )
    toast('已绑定Telegram')
    emit('done')
  } catch (e) {
    error.value = errorText(e)
  }
})
</script>

<template>
  <section
    class="gap-4 grid max-w-105 w-full justify-items-center"
    aria-label="绑定Telegram"
  >
    <h1 class="font-bold m-0 text-24">绑定Telegram</h1>
    <p
      v-if="error"
      class="text-destructive leading-[1.6] m-0 text-center text-15"
      role="alert"
    >
      {{ error }}
    </p>
    <Spinner v-else label="正在绑定" />
  </section>
</template>
