import { afterEach, expect, it, vi } from 'vitest'
import { createVaporApp } from 'vue'
import { APIError } from '../api'
import { mockApi } from '../testing/api'
import InviteSetup from './InviteSetup.vue'

vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), replace: vi.fn(), resolve }) }
})

const TOKEN = 'T'.repeat(43)
let unmount = () => {}
afterEach(() => {
  unmount()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function mount(done = vi.fn()) {
  const el = document.createElement('div')
  document.body.append(el)
  // A Vapor app's root props are getters.
  const app = createVaporApp(InviteSetup, {
    token: () => TOKEN,
    onDone: () => done,
  })
  app.mount(el)
  unmount = () => {
    unmount = () => {}
    app.unmount()
  }
  return { el, done }
}
const home = (el: Element) =>
  el.querySelector<HTMLAnchorElement>('a[aria-label="首页"]')

it('asks for a nickname while the invite is good, with Home beside', async () => {
  const api = mockApi(() => ({ joined: false }))
  const { el, done } = mount()
  // Home from the first moment, before the link is checked.
  expect(home(el)?.getAttribute('href')).toBe('/')
  await vi.waitFor(() =>
    expect(el.querySelector('button[type=submit]')).not.toBeNull(),
  )
  expect(api).toHaveBeenCalledWith(
    '/auth/invite/check',
    expect.objectContaining({ body: JSON.stringify({ token: TOKEN }) }),
  )
  expect(el.querySelector('input')).not.toBeNull()
  expect(done).not.toHaveBeenCalled()
  expect(home(el)).not.toBeNull()
})

it('takes an older server’s empty answer for an invite still good', async () => {
  // 204, as the check answered before it said `joined`.
  mockApi(() => undefined)
  const { el, done } = mount()
  await vi.waitFor(() =>
    expect(el.querySelector('button[type=submit]')).not.toBeNull(),
  )
  expect(el.querySelector('[role=alert]')).toBeNull()
  expect(done).not.toHaveBeenCalled()
})

it('takes the user of a used invite home', async () => {
  mockApi(() => ({ joined: true }))
  const { done } = mount()
  await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
})

it('shows anyone else that the link is gone, with Home still there', async () => {
  mockApi(() => {
    throw new APIError(403, '邀请链接已失效')
  })
  const { el, done } = mount()
  await vi.waitFor(() =>
    expect(el.querySelector('[role=alert]')?.textContent).toBe(
      '邀请链接已失效',
    ),
  )
  expect(el.querySelector('input')).toBeNull()
  expect(done).not.toHaveBeenCalled()
  expect(home(el)?.getAttribute('href')).toBe('/')
})

it('disables creating the passkey where passkeys do not work, and says why', async () => {
  // jsdom has no WebAuthn.
  mockApi(() => ({ joined: false }))
  const { el } = mount()
  const submit = () =>
    el.querySelector<HTMLButtonElement>('button[type=submit]')
  await vi.waitFor(() => expect(submit()).not.toBeNull())
  el.querySelector('input')!.value = '小明'
  el.querySelector('input')!.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(submit()!.disabled).toBe(true))
  expect(el.textContent).toContain('此浏览器不支持通行密钥。')
})

it('lets the nickname and passkey through where WebAuthn is there', async () => {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {})
  mockApi(() => ({ joined: false }))
  const { el } = mount()
  const submit = () =>
    el.querySelector<HTMLButtonElement>('button[type=submit]')
  await vi.waitFor(() => expect(submit()).not.toBeNull())
  el.querySelector('input')!.value = '小明'
  el.querySelector('input')!.dispatchEvent(new Event('input'))
  await vi.waitFor(() => expect(submit()!.disabled).toBe(false))
  expect(el.textContent).not.toContain('此浏览器不支持通行密钥')
})
