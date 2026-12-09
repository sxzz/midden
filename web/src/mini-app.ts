import {
  AccessDeniedError,
  backButton,
  downloadFile,
  hapticFeedback,
  init,
  initData,
  miniApp,
  openLink,
  safeDownloadFile,
  safeRetrieveLaunchParams,
  settingsButton,
  shareURL,
  swipeBehavior,
  themeParams,
  viewport,
  type BackButton,
  type SafeAreaInsets,
  type SettingsButton,
} from '@tma.js/sdk'
import type { Host, HostButton, Insets } from './host'

// Telegram Mini App through @tma.js/sdk. host.ts imports this module only
// once Telegram opened the page, so a browser elsewhere never loads it.

const insets = (from: SafeAreaInsets): Insets => ({
  top: from.top,
  right: from.right,
  bottom: from.bottom,
  left: from.left,
})
const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 }

/**
 * A button of Telegram's, mounted when the client has it; on an older
 * client it does nothing, so the page need not ask.
 */
function button(component: BackButton | SettingsButton): HostButton {
  if (!component.isSupported())
    return { show: () => {}, hide: () => {}, onClick: () => () => {} }
  component.mount()
  return {
    show: () => component.show(),
    hide: () => component.hide(),
    onClick: (fn) => component.onClick(fn),
  }
}

/**
 * Starts the SDK and gives the Mini App as host.ts uses it, or undefined
 * when Telegram's launch parameters are nowhere to be found (the address,
 * the first navigation's, or what the SDK kept in `sessionStorage` for the
 * visit): then it is a browser after all.
 */
export function connect(): Host | undefined {
  const found = safeRetrieveLaunchParams()
  if (!found.ok) return undefined
  const launchParams = found.data
  init({ launchParams })
  // Read without the signature, which only the server checks: a name to
  // offer, never trusted.
  initData.safeRestore()
  miniApp.mount()
  if (swipeBehavior.isSupported()) swipeBehavior.mount()
  // Asks Telegram for the safe areas and the viewport; until it answers,
  // `frame` has the launch parameters' fullscreen and no insets. No
  // timeout: given up on, the viewport would never follow Telegram again.
  void viewport.safeMount().catch(() => {})
  return {
    initData: launchParams.tgWebAppData ?? '',
    startParam: launchParams.tgWebAppStartParam ?? initData.startParam(),
    firstName: initData.user()?.first_name,
    platform: launchParams.tgWebAppPlatform,
    dark: () => themeParams.isDark(),
    frame: () =>
      viewport.isMounted()
        ? {
            fullscreen: viewport.isFullscreen(),
            safe: insets(viewport.safeAreaInsets()),
            content: insets(viewport.contentSafeAreaInsets()),
          }
        : {
            fullscreen: !!launchParams.tgWebAppFullscreen,
            safe: NONE,
            content: NONE,
          },
    onTheme: (fn) => themeParams.state.subscribe(() => fn()),
    onFrame: (fn) => viewport.state.subscribe(() => fn()),
    start() {
      miniApp.ready()
      viewport.expand()
      if (swipeBehavior.isMounted()) swipeBehavior.disableVertical()
    },
    requestFullscreen: viewport.requestFullscreen.isSupported()
      ? () => {
          void viewport.safeRequestFullscreen().catch(() => {})
        }
      : undefined,
    exitFullscreen: viewport.exitFullscreen.isSupported()
      ? () => {
          void viewport.safeExitFullscreen().catch(() => {})
        }
      : undefined,
    paint(color) {
      // Before 6.9 the header takes only the theme's own two colours.
      if (miniApp.setHeaderColor.supports('rgb'))
        miniApp.safeSetHeaderColor(color)
      if (miniApp.setBgColor.isSupported()) miniApp.safeSetBgColor(color)
      if (miniApp.setBottomBarColor.isSupported())
        miniApp.safeSetBottomBarColor(color)
    },
    backButton: button(backButton),
    settingsButton: settingsButton.isSupported()
      ? button(settingsButton)
      : undefined,
    haptics: hapticFeedback.isSupported() ? hapticFeedback : undefined,
    downloadFile: downloadFile.isSupported()
      ? async (url, fileName) => {
          const result = await safeDownloadFile(url, fileName)
          // Declined by the user: nothing went wrong.
          if (!result.ok && !(result.error instanceof AccessDeniedError))
            throw result.error
        }
      : undefined,
    openLink: (url) => openLink(url),
    shareURL: shareURL.isSupported() ? (url) => shareURL(url) : undefined,
  }
}
