import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, vaporInteropPlugin } from 'vue'
import { mockApi } from '../testing/api'
import TelegramAccount from './TelegramAccount.vue'
import type { TelegramState } from '../api'

vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return { useRouter: () => ({ push: vi.fn(), resolve }) }
})

const LINK = `https://t.me/MiddenBot?startapp=b_${'A'.repeat(43)}`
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
  const app = createApp({ render: () => h(TelegramAccount) }).use(
    vaporInteropPlugin,
  )
  app.mount(el)
  unmount = () => app.unmount()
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
const openSheet = () =>
  document.querySelector<HTMLDialogElement>('dialog.sheet[open]')

it('shows nothing without a running bot', async () => {
  mockApi(() => ({ bot: null, binding: null, pending: null }))
  const el = mount()
  await settle()
  expect(el.querySelector('section')).toBeNull()
  expect(button(el, '绑定Telegram')).toBeUndefined()
})

it('makes a bind link, shows it to open or copy, and notices the binding', async () => {
  let state: TelegramState = { bot: 'MiddenBot', binding: null, pending: null }
  const sent: string[] = []
  mockApi((path, request) => {
    if (request.method !== 'GET') sent.push(`${request.method} ${path}`)
    if (path === '/telegram/bind') {
      const made = { url: LINK, expires_at: soon() }
      state = { ...state, pending: made }
      return made
    }
    return state
  })
  const el = mount()
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
  button(el, '绑定Telegram')!.click()
  await vi.waitFor(() => expect(openSheet()).not.toBeNull())
  const sheet = openSheet()!
  expect(sent).toEqual(['POST /telegram/bind'])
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
    return {
      bot: 'MiddenBot',
      binding: null,
      pending: { url: LINK, expires_at: soon() },
    }
  })
  const el = mount()
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
  button(el, '绑定Telegram')!.click()
  await settle()
  expect(openSheet()?.querySelector('input')?.value).toBe(LINK)
  expect(sent).toEqual([])
})

it('unbinds once confirmed', async () => {
  let state: TelegramState = {
    bot: 'MiddenBot',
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
    return state
  })
  const el = mount()
  await vi.waitFor(() => expect(el.textContent).toContain('Ann'))
  button(el, '解绑')!.click()
  await settle()
  const sheet = openSheet()!
  expect(sheet.textContent).toContain('解绑Telegram？')
  expect(sheet.textContent).toContain('Ann将不能登录Mini App。')
  button(sheet, '解绑')!.click()
  await vi.waitFor(() => expect(sent).toEqual(['DELETE /telegram']))
  await vi.waitFor(() => expect(button(el, '绑定Telegram')).toBeDefined())
})
