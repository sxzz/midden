import type { Page } from './test'

// Telegram's Mini App, faked as Telegram's apps are to the page: launch
// parameters, and the bridge (`TelegramWebviewProxy.postEvent`) that
// @tma.js/sdk calls. The fake answers what Telegram answers (the viewport,
// the safe areas, fullscreen, a download) and keeps what the page set (the
// header's colour, the buttons, haptics) for the test to read.

export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}
export interface MiniAppOptions {
  /** `tgWebAppData`, as Telegram signs it and the server checks it. */
  initData?: string
  /** A Mini App link's `startapp`. */
  startParam?: string
  /** `ios`, `android`, `tdesktop`… */
  platform?: string
  /** The Bot API the client has. */
  version?: string
  /** Telegram's theme (`bg_color`, …). */
  theme?: Record<string, string>
  fullscreen?: boolean
  safe?: Insets
  content?: Insets
  /**
   * Where the launch parameters are: kept for the visit (as after a
   * reload), or left to the test to put in the address it opens.
   */
  launch?: 'kept' | 'address'
  /** A download Telegram fails with this message. */
  downloadFails?: string
}
/** What the page set through the bridge, as the fake keeps it. */
export interface TelegramState {
  header: string
  backButton: boolean
  settingsButton: boolean
  /** Each haptic: `selection_change`, `impact medium`, `notification success`. */
  haptics: string[]
  downloads: { url: string; file_name: string }[]
  opened: string[]
  /** `t.me` links opened inside Telegram, as their path and query. */
  telegramLinks: string[]
  /** Every method the page called, by name. */
  methods: string[]
}

const NONE = { top: 0, right: 0, bottom: 0, left: 0 }
/** Init data as Telegram gives it, for a user named Ann; unsigned. */
export const INIT_DATA = new URLSearchParams({
  user: JSON.stringify({ id: 42, first_name: 'Ann' }),
  auth_date: '1767225600',
  hash: 'fixture',
}).toString()

/** The launch parameters, as Telegram puts them in the address. */
export function launchParams(options: MiniAppOptions = {}) {
  const params = new URLSearchParams({
    tgWebAppData: options.initData ?? INIT_DATA,
    tgWebAppPlatform: options.platform ?? 'tdesktop',
    tgWebAppVersion: options.version ?? '9.0',
    tgWebAppThemeParams: JSON.stringify(options.theme ?? {}),
  })
  if (options.startParam) params.set('tgWebAppStartParam', options.startParam)
  if (options.fullscreen) params.set('tgWebAppFullscreen', '1')
  return params.toString()
}

/** Opens the page in the fake Mini App: call before `page.goto`. */
export async function miniApp(page: Page, options: MiniAppOptions = {}) {
  await page.addInitScript(
    ({ launch, given }) => {
      if (launch) sessionStorage.setItem('tma.js/launch-params', launch)
      let fullscreen = !!given.fullscreen
      const state: TelegramState = {
        header: '',
        backButton: false,
        settingsButton: false,
        haptics: [],
        downloads: [],
        opened: [],
        telegramLinks: [],
        methods: [],
      }
      /** Telegram's apps call this to tell the page something. */
      const emit = (name: string, payload?: unknown) =>
        (
          globalThis as unknown as {
            Telegram?: {
              WebView?: { receiveEvent?: (n: string, p?: unknown) => void }
            }
          }
        ).Telegram?.WebView?.receiveEvent?.(name, payload)
      const answer = (name: string, payload?: unknown) =>
        setTimeout(emit, 0, name, payload)
      const methods: Record<string, (params: any) => void> = {
        web_app_request_viewport: () =>
          answer('viewport_changed', {
            height: innerHeight,
            width: innerWidth,
            is_expanded: true,
            is_state_stable: true,
          }),
        web_app_request_safe_area: () =>
          answer('safe_area_changed', given.safe),
        web_app_request_content_safe_area: () =>
          answer('content_safe_area_changed', given.content),
        web_app_request_theme: () =>
          answer('theme_changed', { theme_params: given.theme }),
        web_app_request_fullscreen: () => {
          if (fullscreen)
            return answer('fullscreen_failed', { error: 'ALREADY_FULLSCREEN' })
          fullscreen = true
          answer('fullscreen_changed', { is_fullscreen: true })
        },
        web_app_exit_fullscreen: () => {
          if (!fullscreen)
            return answer('fullscreen_failed', { error: 'ALREADY_EXITED' })
          fullscreen = false
          answer('fullscreen_changed', { is_fullscreen: false })
        },
        web_app_set_header_color: ({ color }) => (state.header = color),
        web_app_setup_back_button: ({ is_visible }) =>
          (state.backButton = is_visible),
        web_app_setup_settings_button: ({ is_visible }) =>
          (state.settingsButton = is_visible),
        web_app_trigger_haptic_feedback: (params) =>
          state.haptics.push(
            [params.type, params.impact_style ?? params.notification_type]
              .filter(Boolean)
              .join(' '),
          ),
        web_app_request_file_download: (params) => {
          if (given.downloadFails) throw new Error(given.downloadFails)
          state.downloads.push(params)
          answer('file_download_requested', { status: 'downloading' })
        },
        web_app_open_link: ({ url }) => state.opened.push(url),
        web_app_open_tg_link: ({ path_full }) =>
          state.telegramLinks.push(path_full),
      }
      Object.assign(globalThis, {
        TelegramWebviewProxy: {
          postEvent(name: string, data: string) {
            state.methods.push(name)
            methods[name]?.(data ? JSON.parse(data) : undefined)
          },
        },
        fakeTelegram: { state, emit },
      })
    },
    {
      launch: options.launch === 'address' ? '' : launchParams(options),
      given: {
        fullscreen: options.fullscreen,
        safe: options.safe ?? NONE,
        content: options.content ?? NONE,
        theme: options.theme ?? {},
        downloadFails: options.downloadFails,
      },
    },
  )
}

interface Fake {
  state: TelegramState
  emit: (name: string, payload?: unknown) => void
}
/** What the page set in the fake Telegram. */
export const telegramState = (page: Page) =>
  page.evaluate(() =>
    structuredClone(
      (globalThis as unknown as { fakeTelegram: Fake }).fakeTelegram.state,
    ),
  )

/** Sends the page an event of Telegram's: `back_button_pressed`, … */
export const telegramEvent = (page: Page, name: string, payload?: unknown) =>
  page.evaluate(
    ([name, payload]) =>
      (globalThis as unknown as { fakeTelegram: Fake }).fakeTelegram.emit(
        name as string,
        payload,
      ),
    [name, payload] as const,
  )

/** What loads the Mini App's SDK (`mini-app.ts`, @tma.js) or asks telegram.org. */
const TELEGRAM = /^https:\/\/telegram\.org\/|\/mini-app[.-]|tma\.js|tma__js/
/** The page's requests for Telegram's code, from now on. */
export function telegramRequests(page: Page) {
  const seen: string[] = []
  page.on('request', (r) => {
    if (TELEGRAM.test(r.url())) seen.push(r.url())
  })
  return seen
}
