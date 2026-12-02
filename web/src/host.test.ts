import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  document.head.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetModules()
  history.replaceState(null, '', '/')
  sessionStorage.clear()
})

// Opened by Telegram, which puts its launch parameters in the address.
const inTelegram = () =>
  history.replaceState(null, '', '/#tgWebAppData=signed&tgWebAppVersion=9.0')

const scripts = () =>
  [...document.head.querySelectorAll('script')].map((s) => s.src)
const SDK = 'https://telegram.org/js/telegram-web-app.js'

it('never loads the Telegram script for a public link', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  await loadHost('/s/AbCdEfGhIjKlMnOpQrStUv_-/collection/1')
  expect(scripts()).toEqual([])
})

it('never loads the Telegram script for a /passkey link', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  await loadHost('/passkey')
  expect(scripts()).toEqual([])
})

it('never loads the Telegram script for a /login link, whose token it would keep', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  await loadHost('/login')
  expect(scripts()).toEqual([])
})

it('loads the Telegram script for an invite and a bind link, opened in the Mini App too', async () => {
  inTelegram()
  for (const path of ['/invite', '/bind', '/logins']) {
    const { loadHost } = await import('./host')
    void loadHost(path)
    expect([path, scripts()]).toEqual([path, [SDK]])
    document.head.replaceChildren()
    vi.resetModules()
  }
})

it('loads the Telegram script once for the owner, settling even if it fails', async () => {
  inTelegram()
  const { loadHost } = await import('./host')
  let settled = false
  const first = loadHost('/').then(() => (settled = true))
  void loadHost('/')
  expect(scripts()).toEqual([SDK])
  await Promise.resolve()
  expect(settled).toBe(false)
  document.head.querySelector('script')!.dispatchEvent(new Event('error'))
  await first
  expect(settled).toBe(true)
  await loadHost('/collection/1')
  expect(scripts()).toEqual([SDK])
})

it('never loads the Telegram script in a browser Telegram did not open', async () => {
  const { loadHost } = await import('./host')
  await loadHost('/')
  await loadHost('/collection/1')
  expect(scripts()).toEqual([])
})

it('tells Telegram opened the page by what it leaves, without its script', async () => {
  const { openedInTelegram } = await import('./host')
  expect(openedInTelegram()).toBe(false)
  inTelegram()
  expect(openedInTelegram()).toBe(true)
  // Reloaded within the visit: the parameters are gone from the address,
  // kept by Telegram's script.
  history.replaceState(null, '', '/settings')
  expect(openedInTelegram()).toBe(false)
  sessionStorage.setItem('__telegram__initParams', '{}')
  expect(openedInTelegram()).toBe(true)
  sessionStorage.clear()
  // The bridge Telegram's apps put in the page.
  vi.stubGlobal('TelegramWebviewProxy', { postEvent: () => {} })
  expect(openedInTelegram()).toBe(true)
})

it('leaves a Telegram already present alone', async () => {
  vi.stubGlobal('Telegram', { WebApp: { initData: 'fixture' } })
  const { loadHost } = await import('./host')
  await loadHost('/')
  expect(scripts()).toEqual([])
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

it('follows a start parameter once, before the router reads the address', async () => {
  vi.stubGlobal('Telegram', {
    WebApp: {
      initData: 'signed',
      initDataUnsafe: { start_param: `c_${ID}` },
    },
  })
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  const { followStartParam } = await import('./host')
  followStartParam()
  expect(location.pathname).toBe(`/collection/${ID}`)
  // Reloaded later elsewhere, with the same launch data: stays.
  history.replaceState(null, '', '/settings')
  followStartParam()
  expect(location.pathname).toBe('/settings')
  // An unknown parameter opens the app as it is.
  vi.stubGlobal('Telegram', {
    WebApp: { initData: 'signed', initDataUnsafe: { start_param: 'nope' } },
  })
  followStartParam()
  expect(location.pathname).toBe('/settings')
  history.replaceState(null, '', '/')
})

/** A Mini App with Bot API 8.0's insets, whose events `emit` fires. */
function fakeMiniApp(state: Record<string, unknown> = {}) {
  const handlers = new Map<string, Set<() => void>>()
  const calls: string[] = []
  const noop = () => {}
  const tg = {
    initData: 'signed',
    // Telegram's own colours, which the page does not take.
    themeParams: {
      bg_color: '#f5f5f5',
      secondary_bg_color: '#f4f4f5',
      text_color: '#222222',
    } as Record<string, string>,
    colorScheme: 'light',
    isVersionAtLeast: () => true,
    ready: noop,
    expand: () => calls.push('expand'),
    requestFullscreen: () => calls.push('requestFullscreen'),
    disableVerticalSwipes: noop,
    setHeaderColor: (color: string) => calls.push(`header ${color}`),
    setBackgroundColor: (color: string) => calls.push(`background ${color}`),
    setBottomBarColor: (color: string) => calls.push(`bottom bar ${color}`),
    onEvent: (name: string, fn: () => void) => {
      if (!handlers.has(name)) handlers.set(name, new Set())
      handlers.get(name)!.add(fn)
    },
    offEvent: (name: string, fn: () => void) => handlers.get(name)?.delete(fn),
    BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
    isFullscreen: false,
    safeAreaInset: { top: 0, right: 0, bottom: 0, left: 0 },
    contentSafeAreaInset: { top: 0, right: 0, bottom: 0, left: 0 },
    ...state,
  }
  vi.stubGlobal('Telegram', { WebApp: tg })
  const emit = (name: string) => {
    for (const fn of handlers.get(name) ?? []) fn()
  }
  return { tg, emit, calls, handlers }
}
const prop = (name: string) =>
  document.documentElement.style.getPropertyValue(name)
const row = () =>
  document.documentElement.classList.contains('host-control-row')

it('reads the insets of fullscreen, its top counting only there', async () => {
  const { hostInsets } = await import('./host')
  const iphone = {
    safeAreaInset: { top: 59, right: 0, bottom: 34, left: 0 },
    contentSafeAreaInset: { top: 46, right: 0, bottom: 0, left: 0 },
  }
  expect(hostInsets({ ...iphone, isFullscreen: true } as never)).toEqual({
    safe: { top: 59, right: 0, bottom: 34, left: 0 },
    content: { top: 46, right: 0, bottom: 0, left: 0 },
  })
  // Fullsize: Telegram's header is above the page.
  expect(hostInsets({ ...iphone, isFullscreen: false } as never)).toEqual({
    safe: { top: 0, right: 0, bottom: 34, left: 0 },
    content: { top: 0, right: 0, bottom: 0, left: 0 },
  })
  // An older client has none.
  expect(hostInsets({} as never)).toEqual({
    safe: { top: 0, right: 0, bottom: 0, left: 0 },
    content: { top: 0, right: 0, bottom: 0, left: 0 },
  })
})

it('follows the insets as Telegram changes them, and lets go', async () => {
  const { tg, emit, calls, handlers } = fakeMiniApp()
  const { setupHost } = await import('./host')
  const stop = setupHost()
  expect(calls).toContain('expand')
  expect(prop('--host-safe-top')).toBe('0px')
  expect(prop('--host-content-top')).toBe('0px')
  // Gone fullscreen: the status bar, then Telegram's controls under it.
  Object.assign(tg, {
    isFullscreen: true,
    safeAreaInset: { top: 59, right: 0, bottom: 34, left: 0 },
  })
  emit('fullscreenChanged')
  emit('safeAreaChanged')
  expect(prop('--host-safe-top')).toBe('59px')
  expect(prop('--host-safe-bottom')).toBe('34px')
  expect(prop('--host-content-top')).toBe('0px')
  tg.contentSafeAreaInset = { top: 46, right: 0, bottom: 0, left: 0 }
  emit('contentSafeAreaChanged')
  expect(prop('--host-content-top')).toBe('46px')
  // The page's top control goes into the row of Telegram's controls.
  expect(row()).toBe(true)
  // Turned sideways: the notch at the left.
  Object.assign(tg, {
    safeAreaInset: { top: 0, right: 0, bottom: 21, left: 59 },
  })
  emit('safeAreaChanged')
  expect(prop('--host-safe-left')).toBe('59px')
  expect(prop('--host-safe-top')).toBe('0px')
  // Back to fullsize: nothing at the top.
  tg.isFullscreen = false
  emit('fullscreenChanged')
  expect(prop('--host-content-top')).toBe('0px')
  expect(row()).toBe(false)
  tg.isFullscreen = true
  emit('fullscreenChanged')
  expect(row()).toBe(true)
  stop()
  expect(prop('--host-safe-left')).toBe('')
  expect(row()).toBe(false)
  for (const name of [
    'safeAreaChanged',
    'contentSafeAreaChanged',
    'fullscreenChanged',
  ])
    expect(handlers.get(name)?.size).toBe(0)
})

const chrome = (color: string) => [
  `header ${color}`,
  `background ${color}`,
  `bottom bar ${color}`,
]
const root = document.documentElement

it('keeps the page’s own colours in Telegram, only taking light or dark', async () => {
  const { setupHost } = await import('./host')
  const { tg, emit } = fakeMiniApp()
  root.classList.add('dark')
  const stop = setupHost()
  expect(root.classList.contains('dark')).toBe(false)
  for (const name of ['--page', '--card', '--text', '--fill'])
    expect(root.style.getPropertyValue(name)).toBe('')
  tg.themeParams = { bg_color: '#212d3b', secondary_bg_color: '#151e27' }
  tg.colorScheme = 'dark'
  emit('themeChanged')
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
  const { calls, tg, emit } = fakeMiniApp()
  const { darkHostChrome, setupHost } = await import('./host')
  const stop = setupHost()
  expect(calls).toEqual(expect.arrayContaining(chrome('#ffffff')))
  calls.length = 0
  const release = darkHostChrome()
  expect(calls).toEqual(chrome('#000000'))
  calls.length = 0
  release()
  release()
  expect(calls).toEqual(chrome('#ffffff'))
  calls.length = 0
  tg.colorScheme = 'dark'
  emit('themeChanged')
  expect(calls).toEqual(chrome('#121212'))
  stop()
  root.classList.remove('dark')
})

it('leaves the header and bottom bar alone on a client too old for them', async () => {
  const style = document.createElement('style')
  style.textContent = ':root { --page: #ffffff }'
  document.head.append(style)
  const { calls } = fakeMiniApp({
    isVersionAtLeast: (version: string) => version === '6.1',
  })
  const { setupHost } = await import('./host')
  setupHost()()
  expect(calls.filter((c) => !c.startsWith('background'))).toEqual(['expand'])
  expect(calls).toContain('background #ffffff')
})

it('requests fullscreen on mobile Telegram (Bot API 8.0+) when not already fullscreen', async () => {
  const { setupHost } = await import('./host')
  for (const platform of ['ios', 'android']) {
    const { calls } = fakeMiniApp({ platform, isFullscreen: false })
    setupHost()()
    expect(calls).toContain('requestFullscreen')
  }
  for (const state of [
    { platform: 'ios', isFullscreen: true },
    { platform: 'macos', isFullscreen: false },
    { platform: 'tdesktop', isFullscreen: false },
    {
      platform: 'ios',
      isFullscreen: false,
      isVersionAtLeast: (v: string) => v < '8.0',
    },
  ]) {
    const { calls } = fakeMiniApp(state)
    setupHost()()
    expect(calls).not.toContain('requestFullscreen')
  }
})
