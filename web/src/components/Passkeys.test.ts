import { WebAuthnError } from '@simplewebauthn/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaporApp, type Component } from 'vue'
import {
  APIError,
  type LoginMethods as LoginMethodsState,
  type Passkey,
  type WebOrigin,
} from '../api'
import { defaultPasskeyName } from '../passkey'
import { loginStartParam } from '../telegram-login'
import { mockApi } from '../testing/api'
import KeepAliveHost from '../testing/KeepAliveHost.vue'
import LinkLogin from './LinkLogin.vue'
import LoginMethods from './LoginMethods.vue'
import OriginList from './OriginList.vue'
import PasskeyLogin from './PasskeyLogin.vue'
import PasskeySetup from './PasskeySetup.vue'

const browser = vi.hoisted(() => ({
  supported: true,
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}))
vi.mock('@simplewebauthn/browser', async (original) => ({
  ...(await original<typeof import('@simplewebauthn/browser')>()),
  browserSupportsWebAuthn: () => browser.supported,
  startAuthentication: browser.startAuthentication,
  startRegistration: browser.startRegistration,
}))

let unmount = () => {}
beforeEach(() => {
  browser.supported = true
  browser.startAuthentication.mockResolvedValue({ id: 'assertion' })
  browser.startRegistration.mockResolvedValue({ id: 'attestation' })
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(component: Component, props: Record<string, unknown> = {}) {
  const el = document.createElement('div')
  document.body.append(el)
  // The settings page lives in the library's KeepAlive, which loads it.
  const app = createVaporApp(KeepAliveHost, {
    is: () => component,
    viewProps: () => props,
  })
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  return el
}
const button = (el: HTMLElement, text: string) => {
  const found = [...el.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text || b.ariaLabel === text,
  )
  if (!found) throw new Error(`no button reading “${text}”`)
  return found
}
// The clock passkey steps are timed by, moved on by a test.
let elapsed = 0
const elapse = (ms: number) => (elapsed += ms)
beforeEach(() => {
  elapsed = 0
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + elapsed)
})
/** The browser's refusal as @simplewebauthn passes it on. */
const closed = () =>
  new WebAuthnError({
    message: 'The operation either timed out or was not allowed.',
    code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
    cause: new DOMException('closed', 'NotAllowedError'),
  })
const bodies = (api: ReturnType<typeof mockApi>, path: string) =>
  api.mock.calls
    .filter(([p, r]) => p === path && r.method !== 'GET')
    .map(([, r]) => (r.body ? JSON.parse(r.body) : undefined))

describe('login page', () => {
  it('signs in with a passkey', async () => {
    const api = mockApi((path) =>
      path === '/auth/passkey/options' ? { challenge: 'c' } : undefined,
    )
    const done = vi.fn()
    const el = mount(PasskeyLogin, { onDone: done })
    button(el, '使用通行密钥登录').click()
    await vi.waitFor(() => expect(done).toHaveBeenCalled())
    expect(browser.startAuthentication).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'c' },
    })
    expect(bodies(api, '/auth/passkey')).toEqual([
      { response: { id: 'assertion' } },
    ])
  })

  it('shows what the server said, and nothing when the prompt is closed', async () => {
    mockApi((path) => {
      if (path === '/auth/passkey/options') return { challenge: 'c' }
      throw new APIError(400, '找不到这个通行密钥')
    })
    const el = mount(PasskeyLogin)
    button(el, '使用通行密钥登录').click()
    await vi.waitFor(() =>
      expect(el.querySelector('[role=alert]')?.textContent).toBe(
        '找不到这个通行密钥',
      ),
    )
    // Closed by hand: the sheet was up for a while.
    browser.startAuthentication.mockImplementationOnce(() => {
      elapse(3000)
      return Promise.reject(closed())
    })
    button(el, '使用通行密钥登录').click()
    await vi.waitFor(() => expect(el.querySelector('[role=alert]')).toBeNull())
  })

  it('says to open another browser when it refuses before showing anything', async () => {
    mockApi((path) =>
      path === '/auth/passkey/options' ? { challenge: 'c' } : undefined,
    )
    const el = mount(PasskeyLogin)
    // As an app's embedded browser: refused at once, wrapped by the library
    // or not.
    for (const error of [closed(), new DOMException('no', 'NotAllowedError')]) {
      browser.startAuthentication.mockRejectedValueOnce(error)
      button(el, '使用通行密钥登录').click()
      await vi.waitFor(() =>
        expect(el.querySelector('[role=alert]')?.textContent).toBe(
          '无法使用通行密钥。如果是在应用内置的浏览器中，请在Safari或Chrome中打开。',
        ),
      )
      el.querySelector('[role=alert]')!.remove()
    }
  })

  it('disables the button where passkeys do not work, and says why', async () => {
    mockApi(() => undefined)
    browser.supported = false
    const el = mount(PasskeyLogin)
    expect(button(el, '使用通行密钥登录').disabled).toBe(true)
    expect(el.textContent).toContain('此浏览器不支持通行密钥。')
  })

  const telegram = (el: HTMLElement) =>
    [...el.querySelectorAll('a')].find(
      (a) => a.textContent?.trim() === '使用Telegram登录',
    )

  it('links to the server’s bot, which answers with a login link', async () => {
    const api = mockApi((path) =>
      path === '/auth/telegram' ? { bot: 'MiddenBot' } : undefined,
    )
    const el = mount(PasskeyLogin)
    await vi.waitFor(() => expect(telegram(el)).toBeDefined())
    expect(api).toHaveBeenCalledWith(
      '/auth/telegram',
      expect.objectContaining({ method: 'GET' }),
    )
    const link = telegram(el)!
    // Start asks for a login link on this page's own domain.
    expect(link.href).toBe(
      `https://t.me/MiddenBot?start=${await loginStartParam(location.origin)}`,
    )
    expect(link.href).toMatch(/\?start=login_[\w-]{16}$/)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
    // What to do there shows once the link is followed.
    expect(el.textContent).not.toContain('开始')
    link.addEventListener('click', (event) => event.preventDefault())
    link.click()
    await vi.waitFor(() =>
      expect(el.textContent).toContain(
        '在Telegram中点「开始」，再打开Bot回复的链接。',
      ),
    )
  })

  it('has no Telegram option without a bot, or when the server does not say', async () => {
    const api = mockApi(() => ({ bot: null }))
    const none = mount(PasskeyLogin)
    await vi.waitFor(() => expect(api).toHaveBeenCalled())
    await Promise.resolve()
    expect(none.textContent).not.toContain('Telegram')
    expect(button(none, '使用通行密钥登录')).toBeDefined()
    unmount()
    const failing = mockApi(() => {
      throw new APIError(500, '服务暂时不可用')
    })
    const el = mount(PasskeyLogin)
    await vi.waitFor(() => expect(failing).toHaveBeenCalled())
    await Promise.resolve()
    expect(el.textContent).not.toContain('Telegram')
    expect(el.querySelector('[role=alert]')).toBeNull()
  })
})

describe('login link page', () => {
  const TOKEN = 'T'.repeat(43)
  const NOBODY = new APIError(401, '需要登录')
  const posted = (api: ReturnType<typeof mockApi>) =>
    api.mock.calls.filter(([, r]) => r.method !== 'GET').map(([path]) => path)

  it('signs in with the link’s token only when pressed', async () => {
    const api = mockApi((path) => {
      if (path === '/session') throw NOBODY
      return
    })
    const done = vi.fn()
    const el = mount(LinkLogin, { token: TOKEN, onDone: done })
    await vi.waitFor(() =>
      expect(button(el, '在这个浏览器中登录').disabled).toBe(false),
    )
    // Opening the page spends nothing: the link is good once.
    expect(posted(api)).toEqual([])
    expect(el.textContent).not.toContain('切换登录')
    button(el, '在这个浏览器中登录').click()
    await vi.waitFor(() => expect(done).toHaveBeenCalled())
    expect(bodies(api, '/auth/telegram/link')).toEqual([{ token: TOKEN }])
  })

  it('disables creating one where passkeys do not work, and says why', async () => {
    mockApi(() => undefined)
    browser.supported = false
    const el = mount(PasskeySetup, { token: 'T'.repeat(43) })
    expect(button(el, '创建通行密钥').disabled).toBe(true)
    expect(el.textContent).toContain('此浏览器不支持通行密钥。')
  })

  it('says when the link is no longer good', async () => {
    mockApi((path) => {
      if (path === '/session') throw NOBODY
      throw new APIError(403, '链接已失效，请在Telegram中重新发送 /login')
    })
    const done = vi.fn()
    const el = mount(LinkLogin, { token: TOKEN, onDone: done })
    await vi.waitFor(() =>
      expect(button(el, '在这个浏览器中登录').disabled).toBe(false),
    )
    button(el, '在这个浏览器中登录').click()
    await vi.waitFor(() =>
      expect(el.querySelector('[role=alert]')?.textContent).toBe(
        '链接已失效，请在Telegram中重新发送 /login',
      ),
    )
    expect(done).not.toHaveBeenCalled()
  })

  it('goes home when the address has no token to sign in with', async () => {
    for (const token of ['', 'short', 'T'.repeat(44), `${'T'.repeat(42)}!`]) {
      const api = mockApi()
      const done = vi.fn()
      mount(LinkLogin, { token, onDone: done })
      await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
      expect([token, api.mock.calls]).toEqual([token, []])
      unmount()
    }
  })

  it('where someone is signed in, says who and asks before switching', async () => {
    const api = mockApi((path) =>
      path === '/session'
        ? { user: { id: 'u', name: '小明', role: 'viewer' }, can: {} }
        : undefined,
    )
    const done = vi.fn()
    const el = mount(LinkLogin, { token: TOKEN, onDone: done })
    await vi.waitFor(() =>
      expect(el.textContent).toContain('已以「小明」登录。'),
    )
    expect(el.textContent).toContain(
      '这个链接登录的是在Telegram中索取它的账号，可能不是当前账号；切换后，当前的登录会退出。',
    )
    expect(el.textContent).not.toContain('在这个浏览器中登录')
    // Staying spends nothing.
    button(el, '留在当前账号').click()
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect(posted(api)).toEqual([])
    button(el, '切换登录').click()
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(2))
    expect(bodies(api, '/auth/telegram/link')).toEqual([{ token: TOKEN }])
  })
})

describe('registration page', () => {
  it('registers with the link token and a default name', async () => {
    const api = mockApi((path) =>
      path === '/auth/passkey/register/options'
        ? { challenge: 'c' }
        : { id: 'p', name: 'x', rp_id: 'localhost', created_at: '' },
    )
    const done = vi.fn()
    const el = mount(PasskeySetup, { token: 'T'.repeat(43), onDone: done })
    const input = el.querySelector('input')!
    expect(input.value).toContain(location.host)
    input.value = '  我的手机 '
    input.dispatchEvent(new Event('input'))
    button(el, '创建通行密钥').click()
    await vi.waitFor(() => expect(done).toHaveBeenCalled())
    expect(bodies(api, '/auth/passkey/register/options')).toEqual([
      { token: 'T'.repeat(43) },
    ])
    expect(bodies(api, '/auth/passkey/register')).toEqual([
      {
        token: 'T'.repeat(43),
        name: '我的手机',
        response: { id: 'attestation' },
      },
    ])
  })

  it('says when the link is no longer good', async () => {
    mockApi(() => {
      throw new APIError(403, '链接已失效，请在 Telegram 中重新发送 /passkey')
    })
    const el = mount(PasskeySetup, { token: 'T'.repeat(43) })
    button(el, '创建通行密钥').click()
    await vi.waitFor(() =>
      expect(el.querySelector('[role=alert]')?.textContent).toBe(
        '链接已失效，请在 Telegram 中重新发送 /passkey',
      ),
    )
    expect(browser.startRegistration).not.toHaveBeenCalled()
  })
})

describe('passkey management', () => {
  let passkeys: Passkey[]
  /** Whether Telegram signs them in too: then even the last passkey may go. */
  let telegram: boolean
  let api: ReturnType<typeof mockApi>
  /** The login methods as the server lists them. */
  const methods = (): LoginMethodsState => ({
    passkeys,
    telegram: {
      bot: telegram ? 'MiddenBot' : null,
      owner: telegram,
      binding: null,
      pending: null,
    },
    can: {
      remove_passkey: passkeys.length > 1 || telegram,
      unbind_telegram: false,
    },
  })
  beforeEach(() => {
    passkeys = [
      {
        id: 'a',
        name: 'Mac Safari · midden.test',
        rp_id: 'midden.test',
        created_at: '2026-11-01T08:00:00.000Z',
        last_used_at: '2026-11-20T08:00:00.000Z',
      },
      {
        id: 'b',
        name: 'iPhone',
        rp_id: 'archive.example',
        created_at: '2026-11-02T08:00:00.000Z',
      },
    ]
    telegram = true
    api = mockApi((path, request) => {
      if (path === '/login-methods') return methods()
      if (path === '/login-methods/passkeys/options') return { challenge: 'c' }
      if (path === '/login-methods/passkeys') {
        const { name } = JSON.parse(request.body!) as { name: string }
        const added = { id: 'c', name, rp_id: 'localhost', created_at: '' }
        passkeys = [...passkeys, added]
        return added
      }
      const id = path.slice('/login-methods/passkeys/'.length).split('?', 1)[0]
      if (request.method === 'DELETE') {
        passkeys = passkeys.filter((p) => p.id !== id)
        return
      }
      const { name } = JSON.parse(request.body!) as { name: string }
      passkeys = passkeys.map((p) => (p.id === id ? { ...p, name } : p))
      return passkeys.find((p) => p.id === id)
    })
  })

  it('lists name, domain, created and last used', async () => {
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    const rows = [...el.querySelectorAll('.passkey')].map((r) => r.textContent)
    expect(rows[0]).toContain('midden.test')
    expect(rows[0]).toContain('创建于')
    expect(rows[0]).toContain('上次使用')
    expect(rows[1]).toContain('archive.example')
    expect(rows[1]).not.toContain('上次使用')
  })

  it('adds one for this domain without Telegram', async () => {
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    button(el, '添加通行密钥').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.passkey')).toHaveLength(3),
    )
    expect(bodies(api, '/login-methods/passkeys')).toEqual([
      { name: defaultPasskeyName(), response: { id: 'attestation' } },
    ])
  })

  it('disables the add button where passkeys do not work, and says why', async () => {
    browser.supported = false
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    expect(button(el, '添加通行密钥').disabled).toBe(true)
    expect(el.textContent).toContain('此浏览器不支持通行密钥。')
  })

  it('renames', async () => {
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    button(el, '重命名 iPhone').click()
    await vi.waitFor(() =>
      expect(el.querySelector('dialog[open] input')).not.toBeNull(),
    )
    const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
    expect(input.value).toBe('iPhone')
    input.value = '旧手机'
    input.dispatchEvent(new Event('input'))
    button(el, '保存').click()
    await vi.waitFor(() => expect(el.textContent).toContain('旧手机'))
    expect(bodies(api, '/login-methods/passkeys/b')).toEqual([
      { name: '旧手机' },
    ])
  })

  it('confirms before deleting, and notes /passkey for the last one', async () => {
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    button(el, '删除 iPhone').click()
    const sheet = () => el.querySelector('dialog[open]')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.textContent).not.toContain('/passkey')
    expect(api.mock.calls.some(([, r]) => r.method === 'DELETE')).toBe(false)
    button(el, '删除通行密钥').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.passkey')).toHaveLength(1),
    )
    button(el, '删除 Mac Safari · midden.test').click()
    await vi.waitFor(() => expect(sheet()?.textContent).toContain('/passkey'))
    expect(sheet()!.textContent).toContain(
      '之后只能用Telegram登录；可向Bot发送 /passkey 添加新的通行密钥。',
    )
    button(el, '删除通行密钥').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.passkey')).toHaveLength(0),
    )
  })

  it('offers no delete for the last login method, and says why', async () => {
    telegram = false
    passkeys = passkeys.slice(0, 1)
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('Mac Safari'))
    expect(el.textContent).toContain('唯一的登录方式，不能删除。')
    expect(el.textContent).toContain('重命名')
    expect(() => button(el, '删除 Mac Safari · midden.test')).toThrow()
    // With a second passkey either may go, and nothing says otherwise.
    button(el, '添加通行密钥').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.passkey')).toHaveLength(2),
    )
    expect(el.textContent).not.toContain('唯一的登录方式')
    expect(button(el, '删除 Mac Safari · midden.test')).toBeDefined()
  })

  it('reads the list again when the server refuses the last one', async () => {
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    button(el, '删除 iPhone').click()
    await vi.waitFor(() =>
      expect(el.querySelector('dialog[open]')).not.toBeNull(),
    )
    // Telegram went meanwhile, and the other passkey from another browser.
    telegram = false
    passkeys = passkeys.slice(1)
    api.mockImplementation((path, request) => {
      if (request.method === 'DELETE')
        throw new APIError(409, '不能移除最后一种登录方式')
      return methods()
    })
    button(el, '删除通行密钥').click()
    await vi.waitFor(() =>
      expect(el.textContent).toContain('唯一的登录方式，不能删除。'),
    )
    expect(el.querySelectorAll('.passkey')).toHaveLength(1)
  })

  it('signs the other devices out too, unless unchecked', async () => {
    const el = mount(LoginMethods)
    await vi.waitFor(() => expect(el.textContent).toContain('iPhone'))
    const sheet = () => el.querySelector('dialog[open]')
    const option = () =>
      sheet()!.querySelector<HTMLInputElement>('input[type=checkbox]')!
    const deleted = () =>
      api.mock.calls
        .filter(([, r]) => r.method === 'DELETE')
        .map(([path]) => path)
    button(el, '删除 iPhone').click()
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.textContent).toContain('同时退出所有其他设备')
    expect(option().checked).toBe(true)
    button(el, '删除通行密钥').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.passkey')).toHaveLength(1),
    )
    // Unchecked once; the next sheet starts checked again.
    button(el, '删除 Mac Safari · midden.test').click()
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(option().checked).toBe(true)
    option().click()
    button(el, '删除通行密钥').click()
    await vi.waitFor(() => expect(deleted()).toHaveLength(2))
    expect(deleted()).toEqual([
      '/login-methods/passkeys/b?sign_out_others=true',
      '/login-methods/passkeys/a',
    ])
  })
})

describe('domains', () => {
  let origins: WebOrigin[]
  let api: ReturnType<typeof mockApi>
  beforeEach(() => {
    origins = [
      {
        origin: 'https://midden.test',
        passkeys: 0,
        blocked: false,
        stranded: 0,
      },
      {
        id: 'b',
        origin: 'https://archive.example',
        passkeys: 2,
        blocked: false,
        stranded: 0,
        created_at: '2026-11-02T08:00:00.000Z',
      },
    ]
    api = mockApi((path, request) => {
      if (path === '/origins' && request.method === 'GET') return origins
      if (path === '/origins') {
        const { origin } = JSON.parse(request.body!) as { origin: string }
        if (!origin.startsWith('https://'))
          throw new APIError(400, '请输入 https 开头的地址')
        const added = {
          id: 'c',
          origin: new URL(origin).origin,
          passkeys: 0,
          blocked: false,
          stranded: 0,
          created_at: '2026-11-03T08:00:00.000Z',
        }
        origins = [...origins, added]
        return added
      }
      const id = path.slice('/origins/'.length)
      const removed = origins.find((o) => o.id === id)!
      origins = origins.filter((o) => o.id !== id)
      return { passkeys: removed.passkeys }
    })
  })

  it('lists the built-in domain without a delete button', async () => {
    const el = mount(OriginList)
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(2),
    )
    const rows = [...el.querySelectorAll('.origin')]
    expect(rows[0]!.textContent).toContain('midden.test')
    expect(rows[0]!.textContent).toContain('Mini App地址')
    expect(rows[0]!.querySelector('button')).toBeNull()
    expect(rows[1]!.textContent).toContain('2个通行密钥')
    expect(() => button(el, '删除archive.example')).not.toThrow()
  })

  it('adds a domain, showing what the server refuses', async () => {
    const el = mount(OriginList)
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(2),
    )
    button(el, '添加域名').click()
    await vi.waitFor(() =>
      expect(el.querySelector('dialog[open] input')).not.toBeNull(),
    )
    const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
    expect(input.inputMode).toBe('url')
    input.value = 'http://plain.test'
    input.dispatchEvent(new Event('input'))
    await vi.waitFor(() => expect(button(el, '添加').disabled).toBe(false))
    button(el, '添加').click()
    await vi.waitFor(() =>
      expect(el.querySelector('[role=alert]')?.textContent).toContain(
        '请输入 https 开头的地址',
      ),
    )
    input.value = 'https://new.example/'
    input.dispatchEvent(new Event('input'))
    button(el, '添加').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(3),
    )
    expect(bodies(api, '/origins')).toEqual([
      { origin: 'http://plain.test' },
      { origin: 'https://new.example/' },
    ])
  })

  it('confirms removal with the passkeys it deletes, then reports it', async () => {
    const removed = vi.fn()
    const el = mount(OriginList, { onRemoved: removed })
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(2),
    )
    button(el, '删除archive.example').click()
    const sheet = () => el.querySelector('dialog[open]')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.textContent).toContain('将同时删除此域名的2个通行密钥')
    expect(api.mock.calls.some(([, r]) => r.method === 'DELETE')).toBe(false)
    button(el, '删除域名').click()
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(1),
    )
    expect(removed).toHaveBeenCalledOnce()
  })

  it('says how many users removing it leaves with no login method', async () => {
    origins = origins.map((o) => (o.id ? { ...o, stranded: 1 } : o))
    const el = mount(OriginList)
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(2),
    )
    button(el, '删除archive.example').click()
    const sheet = () => el.querySelector('dialog[open]')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.textContent).toContain(
      '将同时删除此域名的2个通行密钥，1个用户将没有任何登录方式',
    )
    // Said, not refused.
    expect(button(el, '删除域名').disabled).toBe(false)
  })

  it('says why a domain with the admin’s last passkey cannot go, and deletes nothing', async () => {
    origins = origins.map((o) => (o.id ? { ...o, blocked: true } : o))
    const removed = vi.fn()
    const el = mount(OriginList, { onRemoved: removed })
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(2),
    )
    button(el, '删除archive.example').click()
    const sheet = () => el.querySelector('dialog[open]')
    await vi.waitFor(() => expect(sheet()).not.toBeNull())
    expect(sheet()!.textContent).toContain(
      '管理员最后的通行密钥在这个域名上，删除后将无法登录，不能删除。先在其他域名添加通行密钥。',
    )
    expect(sheet()!.textContent).not.toContain('将同时删除')
    const confirm = button(el, '删除域名')
    expect(confirm.disabled).toBe(true)
    confirm.click()
    await Promise.resolve()
    expect(api.mock.calls.some(([, r]) => r.method === 'DELETE')).toBe(false)
    expect(removed).not.toHaveBeenCalled()
  })

  it('reads the list again when the server refuses', async () => {
    const el = mount(OriginList)
    await vi.waitFor(() =>
      expect(el.querySelectorAll('.origin')).toHaveLength(2),
    )
    button(el, '删除archive.example').click()
    await vi.waitFor(() =>
      expect(el.querySelector('dialog[open]')).not.toBeNull(),
    )
    // The admin's other passkeys went meanwhile.
    origins = origins.map((o) => (o.id ? { ...o, blocked: true } : o))
    api.mockImplementation((path, request) => {
      if (request.method === 'DELETE')
        throw new APIError(
          409,
          '管理员最后的通行密钥在这个域名上，删除后将无法登录',
        )
      return origins
    })
    button(el, '删除域名').click()
    await vi.waitFor(() => expect(el.querySelector('dialog[open]')).toBeNull())
    expect(el.querySelectorAll('.origin')).toHaveLength(2)
    button(el, '删除archive.example').click()
    await vi.waitFor(() =>
      expect(el.querySelector('dialog[open]')?.textContent).toContain(
        '不能删除',
      ),
    )
  })
})

describe('default name', () => {
  it('names the device and browser, then the domain', () => {
    expect(
      defaultPasskeyName(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        'midden.test',
      ),
    ).toBe('iPhone Safari · midden.test')
    expect(
      defaultPasskeyName(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        'a.test',
      ),
    ).toBe('Mac Chrome · a.test')
    expect(defaultPasskeyName('curl/8', 'a.test')).toBe('a.test')
  })
})
