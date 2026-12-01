import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick } from 'vue'
import { mockApi } from '../testing/api'
import LoginMethods from './LoginMethods.vue'
import type { LoginMethods as Methods, TelegramState } from '../api'

vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), resolve }) }
})

// Telegram among the login methods: TelegramAccount, in the list that
// reads it.
const LINK = `https://t.me/MiddenBot?startapp=b_${'A'.repeat(43)}`
/** The login methods of a user with a passkey beside this Telegram state. */
const methods = (telegram: TelegramState, passkeys = 1): Methods => ({
  passkeys: Array.from({ length: passkeys }, (_, i) => ({
    id: `p${i}`,
    name: 'Mac',
    rp_id: 'midden.test',
    created_at: soon(),
  })),
  telegram,
  can: {
    remove_passkey: passkeys > 1 || !!telegram.binding || telegram.owner,
    unbind_telegram: !!telegram.binding && passkeys > 0,
  },
})
const soon = () => new Date(Date.now() + 10 * 60_000).toISOString()

let unmount = () => {}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (
    this: HTMLDialogElement,
  ) {
    this.open = true
  })
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.open = false
  })
})
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(LoginMethods)
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  return el
}
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}
const button = (root: Element, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text,
  )
/** A button of the page itself, not of a sheet that is closed. */
const rowButton = (root: Element, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text && !b.closest('dialog'),
  )
const titles = (root: Element) =>
  [...root.querySelectorAll('h2')].map((h) => h.textContent)
const openSheet = () =>
  document.querySelector<HTMLDialogElement>('dialog.sheet[open]')

it('shows nothing without a running bot', async () => {
  mockApi(() =>
    methods({ bot: null, owner: false, binding: null, pending: null }),
  )
  const el = mount()
  await vi.waitFor(() => expect(el.textContent).toContain('Mac'))
  expect(titles(el)).toEqual(['通行密钥'])
  expect(button(el, '绑定Telegram')).toBeUndefined()
})

it('makes a bind link, shows it to open or copy, and notices the binding', async () => {
  let state: TelegramState = {
    bot: 'MiddenBot',
    owner: false,
    binding: null,
    pending: null,
  }
  const sent: string[] = []
  mockApi((path, request) => {
    if (request.method !== 'GET') sent.push(`${request.method} ${path}`)
    if (path === '/login-methods/telegram') {
      const made = { url: LINK, expires_at: soon() }
      state = { ...state, pending: made }
      return made
    }
    return methods(state)
  })
  const el = mount()
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
  button(el, '绑定Telegram')!.click()
  await vi.waitFor(() => expect(openSheet()).not.toBeNull())
  const sheet = openSheet()!
  expect(sent).toEqual(['POST /login-methods/telegram'])
  expect(sheet.textContent).toContain('绑定Telegram')
  expect(sheet.textContent).toMatch(/剩\d+分钟，只能用一次。/)
  expect(sheet.querySelector('input')?.value).toBe(LINK)
  const open = [...sheet.querySelectorAll('a')].find(
    (a) => a.textContent?.trim() === '在Telegram中打开',
  )!
  expect(open.href).toBe(LINK)
  expect(open.target).toBe('_blank')
  expect(button(sheet, '复制链接')).toBeDefined()
  // Opened in Telegram meanwhile: bound, and the sheet goes.
  state = {
    bot: 'MiddenBot',
    owner: false,
    binding: { name: 'Ann', username: 'ann', created_at: soon() },
    pending: null,
  }
  await vi.waitFor(() => expect(openSheet()).toBeNull(), { timeout: 5000 })
  await vi.waitFor(() => expect(el.textContent).toContain('@ann'))
  expect(el.textContent).toContain('Ann')
  expect(button(el, '绑定Telegram')).toBeUndefined()
})

it('shows a link still good again rather than making another', async () => {
  const sent: string[] = []
  mockApi((path, request) => {
    if (request.method !== 'GET') sent.push(`${request.method} ${path}`)
    return methods({
      bot: 'MiddenBot',
      owner: false,
      binding: null,
      pending: { url: LINK, expires_at: soon() },
    })
  })
  const el = mount()
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
  button(el, '绑定Telegram')!.click()
  await settle()
  expect(openSheet()?.querySelector('input')?.value).toBe(LINK)
  expect(sent).toEqual([])
})

it('never shows a link that expired: the sheet closes, and the next one is new', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const second = LINK.replace('A'.repeat(43), 'C'.repeat(43))
  let state: TelegramState = {
    bot: 'MiddenBot',
    owner: false,
    binding: null,
    pending: null,
  }
  let made = 0
  mockApi((path, request) => {
    if (path === '/login-methods/telegram' && request.method === 'POST') {
      const link = {
        url: made++ ? second : LINK,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      }
      state = { ...state, pending: link }
      return link
    }
    return methods(state)
  })
  const el = mount()
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
  button(el, '绑定Telegram')!.click()
  await vi.waitFor(() =>
    expect(openSheet()?.querySelector('input')?.value).toBe(LINK),
  )
  // The list read again has it.
  await vi.advanceTimersByTimeAsync(3000)
  expect(openSheet()?.querySelector('input')?.value).toBe(LINK)
  // Ten minutes on the server has dropped it: the sheet goes with it.
  state = { ...state, pending: null }
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  await vi.waitFor(() => expect(openSheet()).toBeNull())
  expect(made).toBe(1)
  button(el, '绑定Telegram')!.click()
  await vi.waitFor(() =>
    expect(openSheet()?.querySelector('input')?.value).toBe(second),
  )
  expect(made).toBe(2)
})

it('makes a new link when the one it read has run out since', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const second = LINK.replace('A'.repeat(43), 'C'.repeat(43))
  const sent: string[] = []
  mockApi((path, request) => {
    if (request.method === 'POST') {
      sent.push(`POST ${path}`)
      return { url: second, expires_at: soon() }
    }
    // Read once, with a minute left; the page then stays open.
    return methods({
      bot: 'MiddenBot',
      owner: false,
      binding: null,
      pending: {
        url: LINK,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    })
  })
  const el = mount()
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
  vi.setSystemTime(Date.now() + 2 * 60_000)
  button(el, '绑定Telegram')!.click()
  await vi.waitFor(() =>
    expect(openSheet()?.querySelector('input')?.value).toBe(second),
  )
  expect(sent).toEqual(['POST /login-methods/telegram'])
})

it('unbinds once confirmed', async () => {
  let state: TelegramState = {
    bot: 'MiddenBot',
    owner: false,
    binding: { name: 'Ann', username: null, created_at: soon() },
    pending: null,
  }
  const sent: string[] = []
  mockApi((path, request) => {
    if (request.method === 'DELETE') {
      sent.push(`DELETE ${path}`)
      state = { ...state, binding: null }
      return
    }
    return methods(state)
  })
  const el = mount()
  await vi.waitFor(() => expect(el.textContent).toContain('Ann'))
  button(el, '解绑')!.click()
  await settle()
  const sheet = openSheet()!
  expect(sheet.textContent).toContain('解绑Telegram？')
  expect(sheet.textContent).toContain(
    'Ann将不能再登录这个Midden，用它登录的其他设备会退出。',
  )
  button(sheet, '解绑')!.click()
  await vi.waitFor(() =>
    expect(sent).toEqual(['DELETE /login-methods/telegram']),
  )
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
})

it('offers no unbind for the last login method, and says why', async () => {
  mockApi(() =>
    methods(
      {
        bot: 'MiddenBot',
        owner: false,
        binding: { name: 'Ann', username: 'ann', created_at: soon() },
        pending: null,
      },
      0,
    ),
  )
  const el = mount()
  await vi.waitFor(() => expect(el.textContent).toContain('@ann'))
  expect(el.textContent).toContain('绑定于')
  expect(el.textContent).toContain('唯一的登录方式，不能解绑。')
  expect(rowButton(el, '解绑')).toBeUndefined()
})

it('shows the admin’s account as the server’s, with nothing to bind or unbind', async () => {
  mockApi(() =>
    methods({ bot: 'MiddenBot', owner: true, binding: null, pending: null }),
  )
  const el = mount()
  await vi.waitFor(() => expect(el.textContent).toContain('管理员账号'))
  expect(el.textContent).toContain(
    '由服务器的OWNER_TELEGRAM_ID指定，不能解绑。',
  )
  expect(titles(el)).toContain('Telegram')
  expect(rowButton(el, '解绑')).toBeUndefined()
  expect(button(el, '绑定Telegram')).toBeUndefined()
})
