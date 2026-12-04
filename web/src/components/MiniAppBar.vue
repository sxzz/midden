<script setup vapor lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useRoute } from 'vue-router'
import { telegramBrowser } from '../host'
import { miniAppBot, miniAppLink } from '../start-links'

/**
 * In Telegram's in-app browser (host.ts's `telegramBrowser`), a slim bar
 * over the page: 「在小程序中打开」 goes to the Mini App's link for this
 * page, which Telegram opens at once. Not behind a public link, which is
 * read without signing in; not without a running bot. Closed, it stays
 * closed for the visit.
 */
const DISMISSED = 'midden:mini-app-bar'
const route = useRoute()
const bot = shallowRef<string | null>()
const dismissed = shallowRef(wasDismissed())
function wasDismissed() {
  try {
    return sessionStorage.getItem(DISMISSED) !== null
  } catch {
    return false
  }
}
onMounted(() => {
  if (dismissed.value || !telegramBrowser()) return
  void miniAppBot().then((name) => (bot.value = name))
})
const href = computed(() =>
  bot.value && !dismissed.value && !route.meta.public
    ? miniAppLink(bot.value, route)
    : undefined,
)
function dismiss() {
  dismissed.value = true
  try {
    sessionStorage.setItem(DISMISSED, '1')
  } catch {}
}
</script>

<template>
  <div
    v-if="href"
    class="pt-[var(--app-inset-top)] bg-card shadow-[inset_0_-1px_0_var(--separator)]"
  >
    <div class="pl-inset pr-1 flex gap-1 min-h-11 items-center">
      <a
        :href="href"
        class="text-link font-semibold py-2.5 flex flex-1 gap-2 min-w-0 items-center text-15"
      >
        <span class="i-ri-telegram-2-line size-4.5" aria-hidden="true" />
        在小程序中打开
      </a>
      <button
        type="button"
        class="icon-button size-9"
        aria-label="关闭"
        title="关闭"
        @click="dismiss"
      >
        <span class="i-lucide-x size-4.5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
