import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick, shallowRef } from 'vue'
import { APIError } from '../api'
import { mockApi, type Request } from '../testing/api'
import TelegramLoginSheet from './TelegramLoginSheet.vue'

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
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The server's side of a login: the states it answers with, in order. */
function mount(states: Record<string, unknown>[], refuse?: string) {
  const sent: { path: string; method: string; body?: unknown }[] = []
  mockApi((path, request: Request) => {
    sent.push({
      path,
      method: request.method,
      ...(request.body ? { body: JSON.parse(request.body) } : {}),
    })
    if (request.method === 'DELETE') return
    if (path === '/account-logins' && refuse) throw new APIError(400, refuse)
    const next = states.length > 1 ? states.shift()! : states[0]!
    return { id: 'login-1', ...next }
  })
  const done: string[] = []
  const open = shallowRef(false)
  const el = document.createElement('div')
  document.body.append(el)
  const app = createVaporApp(TelegramLoginSheet, {
    open: () => open.value,
    // Vapor reads a root prop through a getter, handlers included.
    onDone: () => (id: string) => done.push(id),
    onCancel: () => () => (open.value = false),
  })
  app.mount(el)
  unmount = () => app.unmount()
  const primary = () => el.querySelector<HTMLButtonElement>('.action.primary')
  return { el, sent, done, open, primary }
}

it('shows the code to scan, then asks for the password, then is done', async () => {
  vi.useFakeTimers()
  const { el, sent, done, open, primary } = mount([
    { state: 'starting' },
    { state: 'qr', qr_url: 'tg://login?token=Zml4dHVyZS0x' },
    { state: 'password', password_hint: 'a horse' },
    { state: 'checking' },
    { state: 'done', account_id: 'account-1' },
  ])
  open.value = true
  await nextTick()
  expect(primary()?.textContent?.trim()).toBe('显示二维码')
  // Off by default: a new account is the admin's own.
  expect(
    el.querySelector<HTMLInputElement>('input[role="switch"]')!.checked,
  ).toBe(false)
  primary()!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(sent[0]).toEqual({
    path: '/account-logins',
    method: 'POST',
    body: { platform: 'telegram', scope: 'personal' },
  })
  // It follows the login by asking how it stands.
  await vi.advanceTimersByTimeAsync(1000)
  expect(el.querySelector('svg.qr path')?.getAttribute('d')).toMatch(/^M/)
  await vi.advanceTimersByTimeAsync(1000)
  expect(el.querySelector('svg.qr')).toBeNull()
  expect(el.textContent).toContain('提示：a horse')
  const field = el.querySelector<HTMLInputElement>('input[type="password"]')!
  field.value = 'correct horse'
  field.dispatchEvent(new Event('input'))
  await nextTick()
  primary()!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(sent.at(-1)).toEqual({
    path: '/account-logins/login-1/password',
    method: 'POST',
    body: { password: 'correct horse' },
  })
  await vi.advanceTimersByTimeAsync(1000)
  expect(done).toEqual(['account-1'])
})

it('says what the server refused, and ends a login left open', async () => {
  vi.useFakeTimers()
  const refused = mount([], '还没有配置 Telegram 应用')
  refused.open.value = true
  await nextTick()
  refused.primary()!.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(refused.el.querySelector('[role="alert"]')?.textContent).toContain(
    '还没有配置 Telegram 应用',
  )
  expect(refused.primary()?.textContent?.trim()).toBe('重新开始')
  unmount()
  document.body.replaceChildren()

  const left = mount([{ state: 'qr', qr_url: 'tg://login?token=eA' }])
  left.open.value = true
  await nextTick()
  left.primary()!.click()
  await vi.advanceTimersByTimeAsync(0)
  left.open.value = false
  await nextTick()
  expect(left.sent.at(-1)).toEqual({
    path: '/account-logins/login-1',
    method: 'DELETE',
  })
})
