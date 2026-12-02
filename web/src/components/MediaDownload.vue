<script setup vapor lang="ts">
import { shallowRef } from 'vue'
import { assetURL, errorText, telegramDownload, type Asset } from '../api'
import { host } from '../host'
const props = defineProps<{ asset: Asset }>()
const error = shallowRef('')
async function download(event: MouseEvent) {
  const tg = host()
  if (!tg?.initData || !tg.downloadFile) return
  event.preventDefault()
  error.value = ''
  const { url, fileName } = telegramDownload(props.asset)
  try {
    await tg.downloadFile(url, fileName)
  } catch (e) {
    error.value = errorText(e)
  }
}
</script>

<template>
  <a :href="assetURL(asset, false)" @click="download"><slot /></a>
  <span v-if="error" role="alert">{{ error }}</span>
</template>
