import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Frame, Host } from './host'

// The SDK behind it (mini-app.ts) is a fake: these are host.ts's rules.
const connect = vi.hoisted(() => vi.fn<() => Host | undefined>())
vi.mock('./mini-app', () => ({ connect }))

afterEach(() => {
  document.head.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetModules()
  connect.mockReset()
  history.replaceState(null, '', '/')
  sessionStorage.clear()
})

// Opened by Telegram, which puts its launch parameters in the address.
const inTelegram = () =>
  history.replaceState(
    null,
    '',
    '/#tgWebAppData=signed&tgWebAppVersion=9.0&tgWebAppPlatform=ios',
  )

it('never loads the SDK for a public link', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  await loadHost('/s/AbCdEfGhIjKlMnOpQrStUv_-/collection/1')
  expect(connect).not.toHaveBeenCalled()
})

it('never loads the SDK for a /passkey link', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  await loadHost('/passkey')
  expect(connect).not.toHaveBeenCalled()
})

it('never loads the SDK for a /login link, whose token it would keep', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  await loadHost('/login')
  expect(connect).not.toHaveBeenCalled()
})

it('loads the SDK for an invite and a bind link, opened in the Mini App too', async () => {
  inTelegram()
  for (const path of ['/invite', '/bind', '/logins']) {
    const { loadHost } = await import('./host')
    await loadHost(path)
    expect([path, connect.mock.calls.length]).toEqual([path, 1])
    connect.mockReset()
    vi.resetModules()
  }
})

it('loads the SDK once for the owner, settling even if it fails', async () => {
  inTelegram()
  connect.mockImplementation(() => {
    throw new Error('unreachable')
  })
  const { host, loadHost } = await import('./host')
  await Promise.all([loadHost('/'), loadHost('/')])
  expect(connect).toHaveBeenCalledOnce()
  expect(host()).toBeUndefined()
  await loadHost('/collection/1')
  expect(connect).toHaveBeenCalledOnce()
})

it('is the Mini App the SDK found, and a browser when it found none', async () => {
  inTelegram()
  connect.mockReturnValue(fakeHost().tg)
  const { host, loadHost } = await import('./host')
  await loadHost('/')
  expect(host()?.initData).toBe('signed')
  vi.resetModules()
  connect.mockReturnValue(undefined)
  const again = await import('./host')
  await again.loadHost('/')
  expect(again.host()).toBeUndefined()
})

it('never loads the SDK in a browser Telegram did not open', async () => {
  const { loadHost } = await import('./host')
  await loadHost('/')
  await loadHost('/collection/1')
  expect(connect).not.toHaveBeenCalled()
})

it('tells Telegram opened the page by what it leaves, without the SDK', async () => {
  const { openedInTelegram } = await import('./host')
  expect(openedInTelegram()).toBe(false)
  inTelegram()
  expect(openedInTelegram()).toBe(true)
  // Reloaded within the visit: the parameters are gone from the address,
  // kept by the SDK.
  history.replaceState(null, '', '/settings')
  expect(openedInTelegram()).toBe(false)
  sessionStorage.setItem('tma.js/launch-params', 'tgWebAppVersion=9.0')
  expect(openedInTelegram()).toBe(true)
  sessionStorage.clear()
  // The bridge Telegram's apps put in the page.
  vi.stubGlobal('TelegramWebviewProxy', { postEvent: () => {} })
  expect(openedInTelegram()).toBe(true)
})

const ID = '01a20000-0000-7000-8000-000000000001'
const TOKEN = `${'Ab3'.repeat(14)}x`

it('reads where a Mini App link leads from its start parameter', async () => {
  const { startAddress } = await import('./host')
  expect(startAddress(`c_${ID}`)).toBe(`/collection/${ID}`)
  expect(startAddress(`r_${ID}`)).toBe(`/captures/${ID}`)
  expect(startAddress(`i_${TOKEN}`)).toBe(`/invite#${TOKEN}`)
  expect(startAddress(`b_${TOKEN}`)).toBe(`/bind#${TOKEN}`)
  for (const param of ['', 'x', 'c_', 'c_../settings', 'i_short', 'z_1'])
    expect(startAddress(param)).toBeUndefined()
})

/** Signed in to the Mini App `tg`, as `loadHost` finds it. */
async function open(tg: Host) {
  inTelegram()
  connect.mockReturnValue(tg)
  const host = await import('./host')
  await host.loadHost('/')
  return host
}

it('follows a start parameter once, before the router reads the address', async () => {
  const { followStartParam } = await open(
    fakeHost({ startParam: `c_${ID}` }).tg,
  )
  history.replaceState(null, '', '/')
  followStartParam()
  expect(location.pathname).toBe(`/collection/${ID}`)
  // Reloaded later elsewhere, with the same launch data: stays.
  history.replaceState(null, '', '/settings')
  followStartParam()
  expect(location.pathname).toBe('/settings')
})

it('opens the app as it is for an unknown start parameter', async () => {
  const { followStartParam } = await open(fakeHost({ startParam: 'nope' }).tg)
  history.replaceState(null, '', '/settings')
  followStartParam()
  expect(location.pathname).toBe('/settings')
})

const ZERO = { top: 0, right: 0, bottom: 0, left: 0 }
/**
 * A Mini App with Bot API 8.0's insets: `set` changes its frame or theme
 * and tells the page, as the SDK does when Telegram sends an event.
 */
function fakeHost(state: Partial<Host> = {}) {
  const calls: string[] = []
  const listeners = {
    theme: new Set<() => void>(),
    frame: new Set<() => void>(),
  }
  const listen = (to: Set<() => void>) => (fn: () => void) => {
    to.add(fn)
    return () => {
      to.delete(fn)
    }
  }
  let frame: Frame = { fullscreen: false, safe: ZERO, content: ZERO }
  let dark = false
  const noop = () => {}
  const tg: Host = {
    initData: 'signed',
    platform: 'tdesktop',
    dark: () => dark,
    frame: () => frame,
    onTheme: listen(listeners.theme),
    onFrame: listen(listeners.frame),
    start: () => calls.push('start'),
    requestFullscreen: () => calls.push('requestFullscreen'),
    exitFullscreen: () => calls.push('exitFullscreen'),
    paint: (color) => calls.push(`paint ${color}`),
    backButton: { show: noop, hide: noop, onClick: () => noop },
    openLink: noop,
    ...state,
  }
  const set = (change: { frame?: Partial<Frame>; dark?: boolean }) => {
    if (change.frame) {
      frame = { ...frame, ...change.frame }
      for (const fn of listeners.frame) fn()
    }
    if (change.dark === undefined) {
      return
    }

    dark = change.dark
    for (const fn of listeners.theme) fn()
  }
  return { tg, set, calls, listeners }
}
const prop = (name: string) =>
  document.documentElement.style.getPropertyValue(name)
const row = () =>
  document.documentElement.classList.contains('host-control-row')

it('reads the insets of fullscreen, its top counting only there', async () => {
  const { hostInsets } = await import('./host')
  const iphone = {
    safe: { top: 59, right: 0, bottom: 34, left: 0 },
    content: { top: 46, right: 0, bottom: 0, left: 0 },
  }
  expect(hostInsets({ ...iphone, fullscreen: true })).toEqual({
    safe: { top: 59, right: 0, bottom: 34, left: 0 },
    content: { top: 46, right: 0, bottom: 0, left: 0 },
  })
  // Fullsize: Telegram's header is above the page.
  expect(hostInsets({ ...iphone, fullscreen: false })).toEqual({
    safe: { top: 0, right: 0, bottom: 34, left: 0 },
    content: { top: 0, right: 0, bottom: 0, left: 0 },
  })
  // An older client has none.
  expect(hostInsets({ fullscreen: false, safe: ZERO, content: ZERO })).toEqual({
    safe: ZERO,
    content: ZERO,
  })
})

it('follows the insets as Telegram changes them, and lets go', async () => {
  const { tg, set, calls, listeners } = fakeHost()
  const { setupHost } = await open(tg)
  const stop = setupHost()
  expect(calls).toContain('start')
  expect(prop('--host-safe-top')).toBe('0px')
  expect(prop('--host-content-top')).toBe('0px')
  // Gone fullscreen: the status bar, then Telegram's controls under it.
  set({
    frame: {
      fullscreen: true,
      safe: { top: 59, right: 0, bottom: 34, left: 0 },
    },
  })
  expect(prop('--host-safe-top')).toBe('59px')
  expect(prop('--host-safe-bottom')).toBe('34px')
  expect(prop('--host-content-top')).toBe('0px')
  set({ frame: { content: { top: 46, right: 0, bottom: 0, left: 0 } } })
  expect(prop('--host-content-top')).toBe('46px')
  // The page's top control goes into the row of Telegram's controls.
  expect(row()).toBe(true)
  // Turned sideways: the notch at the left.
  set({ frame: { safe: { top: 0, right: 0, bottom: 21, left: 59 } } })
  expect(prop('--host-safe-left')).toBe('59px')
  expect(prop('--host-safe-top')).toBe('0px')
  // Back to fullsize: nothing at the top.
  set({ frame: { fullscreen: false } })
  expect(prop('--host-content-top')).toBe('0px')
  expect(row()).toBe(false)
  set({ frame: { fullscreen: true } })
  expect(row()).toBe(true)
  stop()
  expect(prop('--host-safe-left')).toBe('')
  expect(row()).toBe(false)
  expect(listeners.frame.size).toBe(0)
  expect(listeners.theme.size).toBe(0)
})

const root = document.documentElement

it('keeps the page’s own colours in Telegram, only taking light or dark', async () => {
  const { tg, set } = fakeHost()
  const { setupHost } = await open(tg)
  root.classList.add('dark')
  const stop = setupHost()
  expect(root.classList.contains('dark')).toBe(false)
  for (const name of ['--page', '--card', '--text', '--fill'])
    expect(root.style.getPropertyValue(name)).toBe('')
  set({ dark: true })
  expect(root.classList.contains('dark')).toBe(true)
  expect(root.style.getPropertyValue('--page')).toBe('')
  stop()
  root.classList.remove('dark')
})

it('gives Telegram’s edges the page colour, black while the viewer is open', async () => {
  // jsdom has no style.css: the tokens as it sets them.
  const style = document.createElement('style')
  style.textContent = ':root { --page: #ffffff } :root.dark { --page: #121212 }'
  document.head.append(style)
  const { tg, calls, set } = fakeHost()
  const { darkHostChrome, setupHost } = await open(tg)
  const stop = setupHost()
  expect(calls).toContain('paint #ffffff')
  calls.length = 0
  const release = darkHostChrome()
  expect(calls).toEqual(['paint #000000'])
  calls.length = 0
  release()
  release()
  expect(calls).toEqual(['paint #ffffff'])
  calls.length = 0
  set({ dark: true })
  expect(calls).toEqual(['paint #121212'])
  stop()
  root.classList.remove('dark')
})

it('requests fullscreen on mobile Telegram (Bot API 8.0+) when not already fullscreen', async () => {
  for (const platform of ['ios', 'android']) {
    const { tg, calls } = fakeHost({ platform })
    const { setupHost } = await open(tg)
    setupHost()()
    expect(calls).toContain('requestFullscreen')
    vi.resetModules()
  }
  for (const [platform, fullscreen, requestFullscreen] of [
    ['ios', true, true],
    ['macos', false, true],
    ['tdesktop', false, true],
    // Before Bot API 8.0 the SDK has none.
    ['ios', false, false],
  ] as const) {
    const { tg, calls, set } = fakeHost({ platform })
    set({ frame: { fullscreen } })
    if (!requestFullscreen) delete tg.requestFullscreen
    const { setupHost } = await open(tg)
    setupHost()()
    expect(calls).not.toContain('requestFullscreen')
    vi.resetModules()
  }
})

it('leaves fullscreen on desktop and web Telegram when launched in it', async () => {
  for (const platform of [
    'tdesktop',
    'macos',
    'web',
    'weba',
    'webk',
    'unknown',
  ]) {
    const launched = fakeHost({ platform })
    launched.set({ frame: { fullscreen: true } })
    const a = await open(launched.tg)
    a.setupHost()()
    expect(launched.calls).toContain('exitFullscreen')
    expect(launched.calls).not.toContain('requestFullscreen')
    vi.resetModules()
    // Gone fullscreen later: the user's choice, kept.
    const windowed = fakeHost({ platform })
    const b = await open(windowed.tg)
    const stop = b.setupHost()
    windowed.set({ frame: { fullscreen: true } })
    expect(windowed.calls).not.toContain('exitFullscreen')
    stop()
    vi.resetModules()
  }
  for (const platform of ['ios', 'android']) {
    const { tg, calls, set } = fakeHost({ platform })
    set({ frame: { fullscreen: true } })
    const { setupHost } = await open(tg)
    setupHost()()
    expect(calls).not.toContain('exitFullscreen')
    vi.resetModules()
  }
})

describe('Telegram’s in-app browser', () => {
  /** As Telegram's apps have it: the method on the object's prototype. */
  class Proxy {
    events: [string, unknown][] = []
    postEvent(type: string, data: string) {
      this.events.push([type, JSON.parse(data)])
    }
  }
  const page = (
    options: {
      proxy?: unknown
      hash?: string
      search?: string
      kept?: string
      storage?: 'blocked'
    } = {},
  ): BrowserWindow => ({
    ...('proxy' in options ? { TelegramWebviewProxy: options.proxy } : {}),
    location: { search: options.search ?? '', hash: options.hash ?? '' },
    sessionStorage: {
      getItem: (key) => {
        if (options.storage === 'blocked') throw new Error('blocked')
        return key === 'tma.js/launch-params' ? (options.kept ?? null) : null
      },
    },
  })

  it('is Telegram’s bridge without the Mini App’s launch data', async () => {
    const { telegramBrowser } = await import('./host')
    const proxy = new Proxy()
    expect(telegramBrowser(page({ proxy }))).toBe(proxy)
    expect(telegramBrowser(page({ proxy, storage: 'blocked' }))).toBe(proxy)
    // Safari, and a bridge that cannot take events.
    expect(telegramBrowser(page())).toBeUndefined()
    expect(telegramBrowser(page({ proxy: {} }))).toBeUndefined()
    // The Mini App: launch data in the address, or kept for the visit.
    for (const mini of [
      { hash: '#tgWebAppData=signed&tgWebAppVersion=9.0' },
      { search: '?tgWebAppData=signed' },
      { kept: 'tgWebAppData=signed' },
    ])
      expect(telegramBrowser(page({ proxy, ...mini }))).toBeUndefined()
  })

  it('is not the Mini App once it has started', async () => {
    inTelegram()
    connect.mockReturnValue(fakeHost({ initData: 'signed' }).tg)
    const { loadHost, telegramBrowser } = await import('./host')
    await loadHost()
    history.replaceState(null, '', '/')
    sessionStorage.clear()
    expect(telegramBrowser(page({ proxy: new Proxy() }))).toBeUndefined()
  })

  it('names the page and paints Telegram’s bars the page’s colour', async () => {
    const { dressBrowser } = await import('./host')
    const root = document.documentElement
    root.style.setProperty('--page', '#ffffff')
    const proxy = new Proxy()
    const stop = dressBrowser(proxy)
    expect(proxy.events).toEqual([
      ['siteName', '存推'],
      ['navigationBarColor', [255, 255, 255, 1]],
      ['actionBarColor', [255, 255, 255, 1]],
    ])
    // The theme changes it: sent again, once.
    proxy.events = []
    root.style.setProperty('--page', '#121212')
    root.classList.add('dark')
    await Promise.resolve()
    root.classList.add('other')
    await Promise.resolve()
    expect(proxy.events).toEqual([
      ['navigationBarColor', [18, 18, 18, 1]],
      ['actionBarColor', [18, 18, 18, 1]],
    ])
    stop()
    root.classList.remove('dark', 'other')
    root.style.removeProperty('--page')
  })

  it('leaves an old client that throws on the events alone', async () => {
    const { dressBrowser } = await import('./host')
    document.documentElement.style.setProperty('--page', '#ffffff')
    const stop = dressBrowser({
      postEvent: () => {
        throw new Error('unknown event')
      },
    })
    stop()
    document.documentElement.style.removeProperty('--page')
  })

  it('is dressed when the page starts there', async () => {
    const proxy = new Proxy()
    vi.stubGlobal('TelegramWebviewProxy', proxy)
    const { setupHost } = await import('./host')
    const stop = setupHost()
    expect(proxy.events[0]).toEqual(['siteName', '存推'])
    stop()
  })
})
