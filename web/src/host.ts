import { appHref } from './app-path'
import { startTheme, syncThemeColor } from './theme'
/** Pixels on each side, as Telegram gives its safe areas. */
export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}
/** A button of Telegram's: back, or Settings in the Mini App's menu. */
export interface HostButton {
  show: () => void
  hide: () => void
  /** Returns the function that stops listening. */
  onClick: (fn: () => void) => () => void
}
/** Fullscreen, and what Telegram's chrome covers on each side. */
export interface Frame {
  /** Bot API 8.0: the page fills the screen, under Telegram's controls. */
  fullscreen: boolean
  /** Bot API 8.0: the device's (status bar, notch, home indicator). */
  safe: Insets
  /** Bot API 8.0: inside the safe area, what Telegram's own controls cover. */
  content: Insets
}
/**
 * The Mini App as the page uses it: @tma.js/sdk behind `mini-app.ts`, which
 * loads only when Telegram opened the page. What the client is too old for
 * is undefined.
 */
export interface Host {
  /**
   * The launch data as Telegram signed it (`tgWebAppData`), which the
   * server checks to sign in; empty when Telegram gave none.
   */
  initData: string
  /** A Mini App link's `startapp`. */
  startParam?: string
  /** The user's first name, from the launch data unchecked. */
  firstName?: string
  /** The Telegram app: `ios`, `android`, `macos`, `tdesktop`, `weba`… */
  platform: string
  /** Whether Telegram's theme is dark: its background, by its lightness. */
  dark: () => boolean
  frame: () => Frame
  /** Calls `fn` when the theme changes; returns the function that stops. */
  onTheme: (fn: () => void) => () => void
  /** Calls `fn` when the frame changes; returns the function that stops. */
  onFrame: (fn: () => void) => () => void
  /** Shows the page: ready, expanded, vertical swipes kept for the page. */
  start: () => void
  /** Bot API 8.0: open fullscreen (mobile Telegram apps). */
  requestFullscreen?: () => void
  /** Header, background and bottom bar in `color` (`#rrggbb`), each where the client can. */
  paint: (color: string) => void
  backButton: HostButton
  /** Bot API 6.10: Settings in the menu of the Mini App. */
  settingsButton?: HostButton
  /** Bot API 6.1; only a phone's app has a motor to give them. */
  haptics?: {
    impactOccurred: (
      style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft',
    ) => void
    notificationOccurred: (type: 'error' | 'success' | 'warning') => void
    selectionChanged: () => void
  }
  /**
   * Bot API 8.0: asks the user to save the file; settles when they answered,
   * rejecting only on a failure (declining is none).
   */
  downloadFile?: (url: string, fileName: string) => Promise<void>
  /** Opens another site's address in the device's browser. */
  openLink: (url: string) => void
  /** Bot API 6.1: the user picks chats to send a link to, the link alone. */
  shareURL?: (url: string) => void
}

let current: Host | undefined
/** The Mini App, once `loadHost` found Telegram had opened the page. */
export const host = () => current

let loading: Promise<void> | undefined
/** Whether an address (a path) is a public link, read by visitors. */
export const isPublicAddress = (path: string) => path.startsWith(appHref('/s/'))
/**
 * A /passkey or /login link, opened in a browser with its token in the
 * fragment, which the SDK must never read as launch parameters and keep in
 * `sessionStorage` for as long as the tab lives: a token there would
 * outlast the page that used it. An invite or a bind link (`/invite`,
 * `/bind`) is opened in the Mini App too, and needs the SDK.
 */
const isLinkAddress = (path: string) =>
  ['/passkey', '/login'].some(
    (page) => path === appHref(page) || path.startsWith(appHref(`${page}/`)),
  )
/** Where the SDK keeps the launch parameters for the visit (@tma.js/bridge). */
const LAUNCH_PARAMS = 'tma.js/launch-params'
/**
 * Whether Telegram may have opened the page, told without loading the SDK
 * (a user agent doesn't tell: only Telegram for Android marks its own), by
 * where the SDK looks: Telegram puts the launch parameters (`tgWebAppData`,
 * …) in the address; the SDK keeps them in `sessionStorage` for the visit,
 * so a reload, with them gone from the address, still counts; and
 * Telegram's apps put their bridge in the page. The SDK's own `isTMA` would
 * have to be in the first chunk to answer this, and keeps what it finds.
 * A browser anywhere else then loads none of the SDK.
 */
export function openedInTelegram(): boolean {
  if (`${location.search}${location.hash}`.includes('tgWebApp')) return true
  if ('TelegramWebviewProxy' in globalThis) return true
  try {
    return sessionStorage.getItem(LAUNCH_PARAMS) !== null
  } catch {
    // Storage blocked: nothing kept to go by.
    return false
  }
}

/**
 * What Telegram's apps put in a page they show (`window.TelegramWebviewProxy`,
 * its methods on its prototype), through which the page posts events
 * (core.telegram.org/api/web-events): the data is JSON, as a string.
 */
export interface WebviewProxy {
  postEvent: (type: string, data: string) => void
}
/** Of the page's window, what `telegramBrowser` reads. */
export interface BrowserWindow {
  TelegramWebviewProxy?: unknown
  location: { search: string; hash: string }
  sessionStorage: Pick<Storage, 'getItem'>
}
/**
 * Telegram's in-app browser, where a link tapped in a chat opens (measured
 * on iOS): Telegram's bridge is in the page, but no Mini App launch data,
 * neither in the address nor kept for the visit. The user agent is not
 * read. Gives the bridge; undefined in a browser or in the Mini App. A
 * Telegram app without the bridge there (Android is unmeasured) is a
 * browser like any other.
 */
export function telegramBrowser(
  w: BrowserWindow = globalThis as unknown as BrowserWindow,
): WebviewProxy | undefined {
  const proxy = w.TelegramWebviewProxy as Partial<WebviewProxy> | undefined
  if (typeof proxy?.postEvent !== 'function') return undefined
  if (current?.initData) return undefined
  if (`${w.location.search}${w.location.hash}`.includes('tgWebAppData'))
    return undefined
  try {
    if (w.sessionStorage.getItem(LAUNCH_PARAMS) !== null) return undefined
  } catch {}
  return proxy as WebviewProxy
}

/**
 * Load the SDK once, when Telegram opened the page, for the owner's app
 * only: a public page, a /passkey link or a /login link never loads it.
 * Settles either way, since a browser signs in without it. Call it before
 * the router first reads the address, as the SDK takes the launch data
 * (`tgWebAppData`) from it.
 */
export function loadHost(path = location.pathname): Promise<void> {
  if (
    current ||
    !openedInTelegram() ||
    isPublicAddress(path) ||
    isLinkAddress(path)
  )
    return Promise.resolve()
  loading ??= import('./mini-app')
    .then(({ connect }) => {
      current = connect()
    })
    .catch(() => {})
  return loading
}

const ID = /^[a-f\d-]{1,64}$/
const TOKEN = /^[\w-]{43}$/
/**
 * Where a Mini App link (`t.me/<bot>?startapp=<param>`, the server's
 * `startParam`) leads: a collection (`c_`), a capture record (`r_`), an
 * invite (`i_`) or a Telegram bind link (`b_`); undefined for anything
 * else. Tokens go in the fragment, as their links on the web have them.
 */
export function startAddress(param: string): string | undefined {
  const value = param.slice(2)
  switch (param.slice(0, 2)) {
    case 'c_':
      return ID.test(value) ? appHref(`/collection/${value}`) : undefined
    case 'r_':
      return ID.test(value) ? appHref(`/captures/${value}`) : undefined
    case 'i_':
      return TOKEN.test(value) ? `${appHref('/invite')}#${value}` : undefined
    case 'b_':
      return TOKEN.test(value) ? `${appHref('/bind')}#${value}` : undefined
  }
}

const OPENED = 'midden:start-param'
/**
 * Opened from a Mini App link: go where it leads, once. Telegram keeps the
 * launch data for the whole visit, so a reload, which has the same
 * parameter, stays where the user went since. Call it after `loadHost` and
 * before the router reads the address; the pages that need signing in
 * (a collection, a record) sign in there as anywhere.
 */
export function followStartParam() {
  const param = current?.startParam
  if (!param) return
  try {
    if (sessionStorage.getItem(OPENED) === param) return
    sessionStorage.setItem(OPENED, param)
  } catch {}
  const address = startAddress(param)
  if (address) history.replaceState(history.state, '', address)
}

const HEX = /^#[\da-f]{6}$/i
/**
 * Light or dark, as Telegram's client is. Only the scheme: the colours stay
 * the page's own (style.css), since Telegram's (`themeParams`) differ from
 * client to client and look dirty next to the page's cards and sheets.
 */
export function applyScheme(scheme?: string) {
  if (scheme !== 'dark' && scheme !== 'light') return
  document.documentElement.classList.toggle('dark', scheme === 'dark')
  syncThemeColor()
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const px = (value: unknown) =>
  typeof value === 'number' && value > 0 ? value : 0
/**
 * The room Telegram's chrome takes from the page on each side: the device's
 * safe area and, inside it, Telegram's own controls (in fullscreen the
 * close and menu pills under the status bar). The top counts only in
 * fullscreen; otherwise Telegram's header is above the page, which then
 * starts below it.
 */
export function hostInsets(frame: Frame): { safe: Insets; content: Insets } {
  const read = (from: Insets): Insets => ({
    top: frame.fullscreen ? px(from.top) : 0,
    right: px(from.right),
    bottom: px(from.bottom),
    left: px(from.left),
  })
  return { safe: read(frame.safe), content: read(frame.content) }
}
/** On <html> while Telegram's controls lie in a row over the page's top. */
export const CONTROL_ROW = 'host-control-row'
/**
 * Hands the insets to style.css, which adds them up with the browser's own
 * (`env(safe-area-inset-*)`) into `--app-inset-*`. In fullscreen the top
 * of the content safe area is the row of Telegram's controls (close or back at
 * the left, the menu at the right), which the page's own top control
 * shares, in the middle (style.css, PageTabs).
 */
export function applyInsets(frame: Frame) {
  const root = document.documentElement
  const { safe, content } = hostInsets(frame)
  for (const side of SIDES) {
    root.style.setProperty(`--host-safe-${side}`, `${safe[side]}px`)
    root.style.setProperty(`--host-content-${side}`, `${content[side]}px`)
  }
  root.classList.toggle(CONTROL_ROW, content.top > 0)
}
function clearInsets() {
  const root = document.documentElement
  for (const side of SIDES) {
    root.style.removeProperty(`--host-safe-${side}`)
    root.style.removeProperty(`--host-content-${side}`)
  }
  root.classList.remove(CONTROL_ROW)
}

/** Open media viewers, which are black whatever the theme. */
let darkViews = 0
/**
 * Telegram's header (in fullscreen, the status bar's backdrop), the colour
 * around the page (overscroll) and the bar below it take the page's own, or
 * black under the viewer, so no edge shows Telegram's colour and the status
 * bar's text reads on what is behind it.
 */
function paintChrome(tg: Host) {
  const page = getComputedStyle(document.documentElement)
    .getPropertyValue('--page')
    .trim()
  const color = darkViews > 0 ? '#000000' : page
  if (!HEX.test(color)) return
  try {
    tg.paint(color)
  } catch {}
}
/** The media viewer is open until the returned function is called. */
export function darkHostChrome() {
  darkViews++
  if (current?.initData) paintChrome(current)
  let done = false
  return () => {
    if (done) return
    done = true
    darkViews--
    if (current?.initData) paintChrome(current)
  }
}

/** The app's name, as Telegram's in-app browser keeps it in its history. */
export const APP_NAME = '存推'

/** `[r, g, b, 1]` of a `#rrggbb` colour, as the in-app browser's bars take it. */
export function rgba(
  hex: string,
): [number, number, number, number] | undefined {
  if (!HEX.test(hex)) return undefined
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 1]
}

/**
 * In Telegram's in-app browser: the history names the page with the app's
 * name, and Telegram's bars (`navigationBarColor`, `actionBarColor`) take
 * the page's background, again whenever the theme changes it (the class
 * `dark` on <html>). An old client may lack the events or throw on them.
 * Scrolling (`allowScroll`) is left as Telegram has it.
 */
export function dressBrowser(proxy: WebviewProxy): () => void {
  const post = (type: string, data: unknown) => {
    try {
      proxy.postEvent(type, JSON.stringify(data))
    } catch {}
  }
  post('siteName', APP_NAME)
  const root = document.documentElement
  let painted = ''
  const paint = () => {
    const color = rgba(getComputedStyle(root).getPropertyValue('--page').trim())
    if (!color || color.join(',') === painted) return
    painted = color.join(',')
    post('navigationBarColor', color)
    post('actionBarColor', color)
  }
  paint()
  const observer = new MutationObserver(paint)
  observer.observe(root, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}

/** On <html> in Telegram, where the page does not zoom (style.css). */
const NO_ZOOM = 'no-zoom'

export function setupHost(back: () => void = () => history.back()) {
  // Lets the collection be reviewed in both schemes outside Telegram.
  const forced = new URLSearchParams(location.search).get('theme')
  if (forced === 'dark' || forced === 'light') applyScheme(forced)
  const tg = current
  if (!tg?.initData) {
    // A browser: the reader's own choice, unless a review forces one.
    if (forced !== 'dark' && forced !== 'light') startTheme()
    const proxy = telegramBrowser()
    return proxy ? dressBrowser(proxy) : () => {}
  }
  // The page does not zoom in Telegram, as Telegram's own screens do not;
  // Text size in Settings makes the text larger instead, and the media viewer zooms
  // its own. The viewport stops a pinch in Telegram's web views, the class
  // (style.css) a browser's that ignores it, `gesturestart` the trackpad's
  // on a Mac.
  const root = document.documentElement
  const viewport = document.querySelector<HTMLMetaElement>(
    'meta[name="viewport"]',
  )
  const pinchable = viewport?.content
  if (viewport) viewport.content += ', maximum-scale=1, user-scalable=no'
  root.classList.add(NO_ZOOM)
  const stopZoom = (event: Event) => event.preventDefault()
  document.addEventListener('gesturestart', stopZoom)
  const theme = () => {
    applyScheme(tg.dark() ? 'dark' : 'light')
    paintChrome(tg)
  }
  const insets = () => applyInsets(tg.frame())
  theme()
  insets()
  tg.start()
  // Menu button and inline web_app launches cannot declare fullscreen in the
  // URL; request it on mobile Telegram clients (Bot API 8.0+) while leaving
  // desktop Telegram in its own window.
  if (
    !tg.frame().fullscreen &&
    (tg.platform === 'ios' || tg.platform === 'android')
  ) {
    try {
      tg.requestFullscreen?.()
    } catch {}
  }
  const stops = [
    tg.onTheme(theme),
    tg.onFrame(insets),
    tg.backButton.onClick(back),
  ]
  return () => {
    document.removeEventListener('gesturestart', stopZoom)
    root.classList.remove(NO_ZOOM)
    if (viewport && pinchable !== undefined) viewport.content = pinchable
    for (const stop of stops) stop()
    clearInsets()
  }
}
export function backButton(show: boolean) {
  if (current?.initData) {
    if (show) current.backButton.show()
    else current.backButton.hide()
  }
}
