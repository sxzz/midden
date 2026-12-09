import { afterEach, expect, it, vi } from 'vitest'

// @tma.js/sdk as a fake: a client of a given Bot API version, recording
// what the page asks of it.
const sdk = vi.hoisted(() => {
  const calls: string[] = []
  const version = { value: 9 }
  const at = (since: number) => () => version.value >= since
  const supported = <T extends object>(since: number, fn: T) =>
    Object.assign(fn, { isSupported: at(since) })
  const button = (name: string, since: number) => ({
    isSupported: at(since),
    mount: () => calls.push(`mount ${name}`),
    show: () => calls.push(`show ${name}`),
    hide: () => calls.push(`hide ${name}`),
    onClick: () => () => {},
  })
  class AccessDeniedError extends Error {}
  const launchParams = {
    ok: true,
    data: {
      tgWebAppData: 'user=%7B%7D&hash=x',
      tgWebAppPlatform: 'ios',
      tgWebAppVersion: '9.0',
      tgWebAppStartParam: 'c_1',
      tgWebAppFullscreen: true,
      tgWebAppThemeParams: {},
    },
  } as { ok: boolean; data?: Record<string, unknown> }
  return {
    calls,
    version,
    launchParams,
    AccessDeniedError,
    safeRetrieveLaunchParams: () => launchParams,
    init: () => calls.push('init'),
    initData: {
      safeRestore: () => {},
      startParam: () => undefined,
      user: () => ({ first_name: 'Ann' }),
    },
    miniApp: {
      mount: () => calls.push('mount miniApp'),
      ready: () => calls.push('ready'),
      setHeaderColor: {
        supports: (feature: string) =>
          feature === 'rgb' && version.value >= 6.9,
      },
      setBgColor: { isSupported: at(6.1) },
      setBottomBarColor: { isSupported: at(7.1) },
      safeSetHeaderColor: (color: string) => calls.push(`header ${color}`),
      safeSetBgColor: (color: string) => calls.push(`background ${color}`),
      safeSetBottomBarColor: (color: string) =>
        calls.push(`bottom bar ${color}`),
    },
    themeParams: { isDark: () => true, state: { subscribe: () => () => {} } },
    viewport: {
      safeMount: () => new Promise(() => {}),
      isMounted: () => false,
      expand: () => calls.push('expand'),
      requestFullscreen: { isSupported: at(8) },
      safeRequestFullscreen: async () => calls.push('requestFullscreen'),
      exitFullscreen: { isSupported: at(8) },
      safeExitFullscreen: async () => calls.push('exitFullscreen'),
      state: { subscribe: () => () => {} },
    },
    swipeBehavior: {
      isSupported: at(7.7),
      isMounted: at(7.7),
      mount: () => calls.push('mount swipeBehavior'),
      disableVertical: () => calls.push('disableVertical'),
    },
    backButton: button('back', 6.1),
    settingsButton: button('settings', 6.1),
    hapticFeedback: supported(6.1, {}),
    downloadFile: supported(8, () => {}),
    safeDownloadFile: vi.fn(),
    openLink: vi.fn(),
    shareURL: Object.assign(vi.fn(), { isSupported: at(6.1) }),
  }
})
vi.mock('@tma.js/sdk', () => sdk)

afterEach(() => {
  sdk.calls.length = 0
  sdk.version.value = 9
  sdk.launchParams.ok = true
})

it('is a browser when the SDK finds no launch parameters', async () => {
  sdk.launchParams.ok = false
  const { connect } = await import('./mini-app')
  expect(connect()).toBeUndefined()
  expect(sdk.calls).not.toContain('init')
})

it('reads the launch data as Telegram gave it, for the server to check', async () => {
  const { connect } = await import('./mini-app')
  const tg = connect()!
  expect(tg).toMatchObject({
    initData: 'user=%7B%7D&hash=x',
    platform: 'ios',
    startParam: 'c_1',
    firstName: 'Ann',
  })
  // Fullscreen from the launch, until Telegram tells the insets.
  expect(tg.frame()).toEqual({
    fullscreen: true,
    safe: { top: 0, right: 0, bottom: 0, left: 0 },
    content: { top: 0, right: 0, bottom: 0, left: 0 },
  })
  expect(tg.dark()).toBe(true)
  tg.start()
  expect(sdk.calls).toEqual(
    expect.arrayContaining(['init', 'ready', 'expand', 'disableVertical']),
  )
  tg.exitFullscreen!()
  expect(sdk.calls).toContain('exitFullscreen')
})

it('paints what the client can: the header from 6.9, the bottom bar from 7.10', async () => {
  const { connect } = await import('./mini-app')
  connect()!.paint('#ffffff')
  expect(sdk.calls.filter((c) => c.includes('#'))).toEqual([
    'header #ffffff',
    'background #ffffff',
    'bottom bar #ffffff',
  ])
  sdk.calls.length = 0
  sdk.version.value = 6.1
  connect()!.paint('#ffffff')
  expect(sdk.calls.filter((c) => c.includes('#'))).toEqual([
    'background #ffffff',
  ])
})

it('leaves out what an older client lacks, and its buttons do nothing', async () => {
  sdk.version.value = 6
  const { connect } = await import('./mini-app')
  const tg = connect()!
  expect(tg.settingsButton).toBeUndefined()
  expect(tg.haptics).toBeUndefined()
  expect(tg.downloadFile).toBeUndefined()
  expect(tg.requestFullscreen).toBeUndefined()
  expect(tg.exitFullscreen).toBeUndefined()
  expect(tg.shareURL).toBeUndefined()
  tg.backButton.show()
  tg.start()
  expect(sdk.calls).not.toContain('show back')
  expect(sdk.calls).not.toContain('disableVertical')
})

it('downloads through Telegram, a declined download being no failure', async () => {
  const { connect } = await import('./mini-app')
  const download = connect()!.downloadFile!
  sdk.safeDownloadFile.mockResolvedValueOnce({ ok: true })
  await download('https://example.org/a.png', 'a.png')
  expect(sdk.safeDownloadFile).toHaveBeenCalledWith(
    'https://example.org/a.png',
    'a.png',
  )
  sdk.safeDownloadFile.mockResolvedValueOnce({
    ok: false,
    error: new sdk.AccessDeniedError(),
  })
  await expect(download('https://example.org/a.png', 'a.png')).resolves.toBe(
    undefined,
  )
  const failure = new Error('下载失败')
  sdk.safeDownloadFile.mockResolvedValueOnce({ ok: false, error: failure })
  await expect(download('https://example.org/a.png', 'a.png')).rejects.toBe(
    failure,
  )
})

it('shares a link through Telegram, with no text', async () => {
  const { connect } = await import('./mini-app')
  connect()!.shareURL!('https://example.org/s/abc')
  expect(sdk.shareURL).toHaveBeenCalledWith('https://example.org/s/abc')
})
