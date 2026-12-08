import { createVaporApp } from 'vue'
import { legacyAddress } from './app-path'
import App from './App.vue'
import { watchInstall } from './composables/useInstall'
import { followStartParam, loadHost } from './host'
import { followShare } from './share'
import { trackInput } from './sheet-focus'
import { trackNavigations, watchStaleChunks } from './stale-chunks'
import { trackTabs } from './tab-state'
import { applyTextSize } from './text-size'
import './style.css'
import 'virtual:uno.css'
// An old address (`/#/captures`, from a bookmark, an old share link or
// an old bot message) becomes the address it means now, before anything
// reads it. Any other fragment is left alone: Telegram's launch data.
const legacy = legacyAddress(location.hash)
if (legacy !== undefined) history.replaceState(history.state, '', legacy)
// The page does not zoom (style.css). Safari's gesture events are a pinch on
// a Mac's trackpad, which touch-action does not cover, and on iOS they back it
// up; the media viewer's own pinch runs on pointer events and is unaffected.
document.addEventListener('gesturestart', (event) => event.preventDefault())
// Sheets start focus by what opened them (sheet-focus.ts).
trackInput()
// Chrome's install prompt may come before the app has mounted.
watchInstall()
// A deploy leaves this page's lazy parts behind: it loads again (stale-chunks.ts).
watchStaleChunks()
// Text size as it changes; index.html applies the stored one before the first paint.
applyTextSize()
// The Mini App's SDK reads its launch data from the address
// (`#tgWebAppData=…`), so the router loads only after the SDK.
void loadHost()
  .then(() => {
    // A Mini App link names a page (startapp): the first address is it.
    followStartParam()
    return import('./router')
  })
  .then(({ router }) => {
    // Set before the first navigation, which installing the router starts.
    followShare(router)
    trackTabs(router)
    trackNavigations(router)
    const app = createVaporApp(App).use(router)
    return router.isReady().then(() => app.mount('#app'))
  })
