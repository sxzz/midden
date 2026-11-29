import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  document.head.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetModules()
})

const scripts = () =>
  [...document.head.querySelectorAll('script')].map((s) => s.src)
const SDK = 'https://telegram.org/js/telegram-web-app.js'

it('never loads the Telegram script for a public link', async () => {
  const { loadHost } = await import('./host')
  await loadHost('/s/AbCdEfGhIjKlMnOpQrStUv_-/collection/1')
  expect(scripts()).toEqual([])
})

it('never loads the Telegram script for a /passkey link', async () => {
  const { loadHost } = await import('./host')
  await loadHost('/passkey')
  expect(scripts()).toEqual([])
})

it('loads the Telegram script once for the owner, settling even if it fails', async () => {
  const { loadHost } = await import('./host')
  let settled = false
  const first = loadHost('#tgWebAppData=signed').then(() => (settled = true))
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
