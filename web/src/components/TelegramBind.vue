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
  <section class="bind" aria-label="绑定Telegram">
    <h1>绑定Telegram</h1>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <Spinner v-else label="正在绑定" />
  </section>
</template>

<style scoped>
.bind {
  display: grid;
  justify-items: center;
  gap: 16px;
  width: 100%;
  max-width: 420px;
}
h1 {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
}
.error {
  margin: 0;
  text-align: center;
  font-size: 15px;
  line-height: 1.6;
  color: var(--destructive);
}
</style>
