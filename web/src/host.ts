import { appHref } from './app-path'
import { startTheme } from './theme'
/** Pixels on each side, as Telegram gives its safe areas. */
export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}
interface Telegram {
  isVersionAtLeast?: (version: string) => boolean
  downloadFile?: (
    params: { url: string; file_name: string },
    callback?: (accepted: boolean) => void,
  ) => void
  initData: string
  /** The launch data unchecked: `start_param` is a Mini App link's `startapp`. */
  initDataUnsafe?: {
    start_param?: string
    user?: { first_name?: string; last_name?: string; username?: string }
  }
  colorScheme: string
  themeParams: Record<string, string | undefined>
  ready: () => void
  expand: () => void
  /** Bot API 8.0: open fullscreen (mobile Telegram apps). */
  requestFullscreen?: () => void
  disableVerticalSwipes?: () => void
  /** Bot API 8.0: the page fills the screen, under Telegram's controls. */
  isFullscreen?: boolean
  /** Bot API 8.0: the device's (status bar, notch, home indicator). */
  safeAreaInset?: Partial<Insets>
  /** Bot API 8.0: inside the safe area, what Telegram's own controls cover. */
  contentSafeAreaInset?: Partial<Insets>
  setHeaderColor?: (color: string) => void
  setBackgroundColor?: (color: string) => void
  onEvent: (name: string, fn: () => void) => void
  offEvent: (name: string, fn: () => void) => void
  /** The Telegram app: `ios`, `android`, `macos`, `tdesktop`, `weba`… */
  platform?: string
  /** Bot API 7.0: Settings in the menu of the Mini App. */
  SettingsButton?: Telegram['BackButton']
  /** Bot API 6.1; only a phone's app has a motor to give them. */
  HapticFeedback?: {
    impactOccurred: (
      style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft',
    ) => void
    notificationOccurred: (type: 'error' | 'success' | 'warning') => void
    selectionChanged: () => void
  }
  BackButton: {
    show: () => void
    hide: () => void
    onClick: (fn: () => void) => void
    offClick: (fn: () => void) => void
  }
  openTelegramLink: (url: string) => void
}
declare global {
  interface Window {
    Telegram?: { WebApp: Telegram }
  }
}
export function host() {
  // eslint-disable-next-line unicorn/prefer-global-this -- The Telegram SDK augments Window.
  return window.Telegram?.WebApp
}

const SDK = 'https://telegram.org/js/telegram-web-app.js'
let loading: Promise<void> | undefined
/** Whether an address (a path) is a public link, read by visitors. */
export const isPublicAddress = (path: string) => path.startsWith(appHref('/s/'))
/** A /passkey link, opened in a browser to add a passkey. */
const isPasskeyAddress = (path: string) =>
  path === appHref('/passkey') || path.startsWith(appHref('/passkey/'))
/**
 * Load Telegram's Mini App script once, for the owner's app only: a public
 * page or a /passkey link never asks telegram.org for anything. Settles
 * either way, since a browser signs in without it. Call it before the
 * router first reads the address, as the script takes the launch data
 * (`tgWebAppData`) from it.
 */
export function loadHost(path = location.pathname): Promise<void> {
  if (host() || isPublicAddress(path) || isPasskeyAddress(path))
    return Promise.resolve()
  loading ??= new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = SDK
    script.addEventListener('load', () => resolve())
    script.addEventListener('error', () => resolve())
    document.head.append(script)
  })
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
  const param = host()?.initDataUnsafe?.start_param
  if (!param) return
  try {
    if (sessionStorage.getItem(OPENED) === param) return
    sessionStorage.setItem(OPENED, param)
  } catch {}
  const address = startAddress(param)
  if (address) history.replaceState(history.state, '', address)
}

const HEX = /^#[\da-f]{6}$/i
type RGB = [number, number, number]
function parse(value: string): RGB {
  const n = Number.parseInt(value.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function format(c: RGB) {
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}
// Perceived brightness, enough to tell a dark theme from a light one.
function brightness([r, g, b]: RGB) {
  return (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255
}
// Positive amount lifts the colour toward white, negative toward black.
function shade(c: RGB, amount: number): RGB {
  const target = amount > 0 ? 255 : 0
  return c.map((v) => Math.round(v + (target - v) * Math.abs(amount))) as RGB
}
function alpha(c: RGB, value: number) {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${value})`
}

/** Maps Telegram theme parameters onto the grouped-list tokens in style.css. */
export function applyTheme(
  params: Record<string, string | undefined>,
  scheme?: string,
) {
  const root = document.documentElement
  const pick = (...keys: string[]) =>
    keys.map((key) => params[key]).find((value) => HEX.test(value || ''))
  const set = (name: string, value?: string) => {
    if (value) root.style.setProperty(name, value)
    else root.style.removeProperty(name)
  }
  const background = pick('bg_color')
  if (!background && !scheme) return
  const base = background ? parse(background) : undefined
  const dark = base ? brightness(base) < 0.5 : scheme === 'dark'
  root.classList.toggle('dark', dark)
  const text = pick('text_color')
  set('--text', text)
  set('--subtle', pick('subtitle_text_color', 'hint_color'))
  set('--link', pick('link_color', 'accent_text_color', 'button_color'))
  set('--destructive', pick('destructive_text_color'))
  set('--separator', pick('section_separator_color'))
  if (!params.section_separator_color && text)
    set('--separator', alpha(parse(text), dark ? 0.08 : 0.11))
  if (!background || !base) return
  // Telegram's own grouped lists sit on a recessed page with raised cards.
  const secondary = pick('secondary_bg_color')
  const page =
    secondary && brightness(parse(secondary)) < brightness(base)
      ? secondary
      : dark
        ? background
        : format(shade(base, -0.05))
  const card =
    pick('section_bg_color') || (dark ? format(shade(base, 0.06)) : background)
  set('--page', page)
  set('--card', card)
  set('--fill', format(shade(parse(card), dark ? 0.07 : -0.06)))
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
export function hostInsets(tg: Telegram): { safe: Insets; content: Insets } {
  const read = (from: Partial<Insets> | undefined): Insets => ({
    top: tg.isFullscreen ? px(from?.top) : 0,
    right: px(from?.right),
    bottom: px(from?.bottom),
    left: px(from?.left),
  })
  return {
    safe: read(tg.safeAreaInset),
    content: read(tg.contentSafeAreaInset),
  }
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
export function applyInsets(tg: Telegram) {
  const root = document.documentElement
  const { safe, content } = hostInsets(tg)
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
 * Telegram's header (in fullscreen, the status bar's backdrop) and the
 * colour around the page take the page's own, or black under the viewer,
 * so the status bar's text reads on what is behind it.
 */
function paintChrome(tg: Telegram) {
  const page = getComputedStyle(document.documentElement)
    .getPropertyValue('--page')
    .trim()
  const color = darkViews > 0 ? '#000000' : page
  if (!HEX.test(color)) return
  try {
    // Before 6.9 the header takes only the theme's own two colours.
    if (tg.isVersionAtLeast?.('6.9')) tg.setHeaderColor?.(color)
    if (tg.isVersionAtLeast?.('6.1')) tg.setBackgroundColor?.(color)
  } catch {}
}
/** The media viewer is open until the returned function is called. */
export function darkHostChrome() {
  darkViews++
  const tg = host()
  if (tg?.initData) paintChrome(tg)
  let done = false
  return () => {
    if (done) return
    done = true
    darkViews--
    const tg = host()
    if (tg?.initData) paintChrome(tg)
  }
}

/** On <html> in Telegram, where the page does not zoom (style.css). */
const NO_ZOOM = 'no-zoom'
const INSET_EVENTS = [
  'safeAreaChanged',
  'contentSafeAreaChanged',
  'fullscreenChanged',
]

export function setupHost(back: () => void = () => history.back()) {
  // Lets the collection be reviewed in both schemes outside Telegram.
  const forced = new URLSearchParams(location.search).get('theme')
  if (forced === 'dark' || forced === 'light') applyTheme({}, forced)
  const tg = host()
  if (!tg?.initData) {
    // A browser: the reader's own choice, unless a review forces one.
    if (forced !== 'dark' && forced !== 'light') startTheme()
    return () => {}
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
    applyTheme(tg.themeParams, tg.colorScheme)
    paintChrome(tg)
  }
  const insets = () => applyInsets(tg)
  theme()
  insets()
  tg.ready()
  tg.expand()
  // Menu button and inline web_app launches cannot declare fullscreen in the
  // URL; request it on mobile Telegram clients (Bot API 8.0+) while leaving
  // desktop Telegram in its own window.
  if (
    !tg.isFullscreen &&
    tg.isVersionAtLeast?.('8.0') &&
    (tg.platform === 'ios' || tg.platform === 'android')
  ) {
    try {
      tg.requestFullscreen?.()
    } catch {}
  }
  tg.disableVerticalSwipes?.()
  tg.onEvent('themeChanged', theme)
  for (const name of INSET_EVENTS) tg.onEvent(name, insets)
  tg.BackButton.onClick(back)
  return () => {
    document.removeEventListener('gesturestart', stopZoom)
    root.classList.remove(NO_ZOOM)
    if (viewport && pinchable !== undefined) viewport.content = pinchable
    tg.offEvent('themeChanged', theme)
    for (const name of INSET_EVENTS) tg.offEvent(name, insets)
    clearInsets()
    tg.BackButton.offClick(back)
  }
}
export function backButton(show: boolean) {
  const tg = host()
  if (tg?.initData) {
    if (show) tg.BackButton.show()
    else tg.BackButton.hide()
  }
}

/** The Mini App, if it is one and Telegram has Bot API `version`. */
export function miniApp(version: string) {
  const tg = host()
  return tg?.initData && tg.isVersionAtLeast?.(version) ? tg : undefined
}
