import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick, type Component } from 'vue'
import { mockApi } from '../testing/api'
import { fakeHost } from '../testing/host'
import KeepAliveHost from '../testing/KeepAliveHost.vue'
import AdminView from './AdminView.vue'
import SettingsView from './SettingsView.vue'
import type { Host } from '../host'

const telegram = vi.hoisted(() => ({ host: undefined as Host | undefined }))
vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: () => telegram.host,
}))
const route = vi.hoisted(() => ({
  params: {} as Record<string, string>,
}))
vi.mock('vue-router', async () => {
  const { resolve } = await import('../testing/router')
  return {
    useRouter: () => ({ push: vi.fn(), resolve }),
    useRoute: () => route,
  }
})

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
  telegram.host = undefined
  route.params = {}
  unmount()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(component: Component, props: Record<string, unknown> = {}) {
  const el = document.createElement('div')
  document.body.append(el)
  // Settings pages live in the library's KeepAlive, which loads them.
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
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}
const titles = (el: HTMLElement) =>
  [...el.querySelectorAll('h2')].map((h2) => h2.textContent?.trim())
const links = (el: HTMLElement) =>
  Object.fromEntries(
    [...el.querySelectorAll('a')].map((a) => [
      a.textContent?.replaceAll(/\s+/g, ''),
      a.getAttribute('href'),
    ]),
  )

describe('Settings', () => {
  it('lists its sections, each a page of its own, and the logout', () => {
    mockApi()
    const el = mount(SettingsView)
    expect(links(el)).toEqual({
      '账号›': '/settings/account',
      '登录方式›': '/settings/login',
      'API令牌›': '/settings/tokens',
      '管理员面板›': '/settings/admin',
      '界面›': '/settings/interface',
      '关于›': '/settings/about',
    })
    // Capture Accounts and Scheduled Updates live under Captures now.
    expect(el.textContent).not.toContain('采集账号')
    expect(el.textContent).not.toContain('定期更新')
    // Outside Telegram a browser session can be ended here.
    expect(el.textContent).toContain('退出登录')
  })

  it('searches its sections and entries by name and line', async () => {
    mockApi()
    const el = mount(SettingsView)
    const input = el.querySelector<HTMLInputElement>('input[type=search]')!
    input.value = '任务'
    input.dispatchEvent(new Event('input'))
    await settle()
    expect(Object.values(links(el))).toEqual(['/settings/admin/jobs'])
    expect(el.querySelector('mark')?.textContent).toBe('任务')
    expect(el.textContent).not.toContain('退出登录')
    input.value = '没有这一项'
    input.dispatchEvent(new Event('input'))
    await settle()
    expect(el.textContent).toContain('没有找到「没有这一项」')
  })

  it('shows a section with its entries, and a line only where it says more', async () => {
    route.params = { section: 'admin' }
    mockApi()
    const el = mount(SettingsView)
    await settle()
    expect(el.querySelector('.pane-hint')).toBeNull()
    expect(links(el)).toMatchObject({
      '用户查看者、邀请与备注›': '/settings/admin/users',
      '域名可以打开网页、用通行密钥登录的地址›': '/settings/admin/origins',
      '存储用量媒体、原始响应与数据库占用的空间›': '/settings/admin/storage',
      '后台任务队列、暂停与限流›': '/settings/admin/jobs',
    })
  })

  it('has Signed-in Devices under Login Methods', async () => {
    route.params = { section: 'login' }
    mockApi((path) => {
      if (path === '/login-methods')
        return {
          passkeys: [],
          telegram: { bot: null, owner: false, binding: null, pending: null },
          can: { remove_passkey: false, unbind_telegram: false },
        }
      if (path === '/sessions')
        return [
          {
            id: 's1',
            current: true,
            method: 'passkey',
            origin: 'https://midden.test',
            device: 'Safari · macOS',
            created_at: '2026-11-01T08:00:00.000Z',
            last_used_at: '2026-11-01T08:00:00.000Z',
            expires_at: '2026-12-01T08:00:00.000Z',
          },
        ]
      return
    })
    const el = mount(SettingsView)
    await settle()
    expect(links(el)).toMatchObject({
      '已登录的设备›': '/settings/login/sessions',
    })
    // Its name and the groups below say what it holds: no line of its own.
    expect(el.querySelector('.pane-hint')).toBeNull()
    unmount()
    route.params = { section: 'login', entry: 'sessions' }
    const entry = mount(SettingsView)
    await vi.waitFor(() => expect(entry.textContent).toContain('当前设备'))
    expect(entry.textContent).toContain('Safari · macOS')
    expect(entry.textContent).not.toContain('添加通行密钥')
  })

  it('shows About: the build and the source', () => {
    route.params = { section: 'about' }
    mockApi()
    const el = mount(SettingsView)
    expect(el.textContent).toContain('版本')
    expect(el.textContent).toContain('构建时间')
    // Another site opens in a new tab.
    const source = [...el.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('源代码'),
    )!
    expect(source.href).toBe('https://github.com/sxzz/midden')
    expect(source.target).toBe('_blank')
    // Version is a whole row too, to the build's commit (in tests, none: the
    // commits).
    const version = [...el.querySelectorAll('a.fact')].find((a) =>
      a.textContent?.includes('版本'),
    ) as HTMLAnchorElement
    expect(version.href).toMatch(
      /^https:\/\/github\.com\/sxzz\/midden\/commits?\//,
    )
    expect(version.target).toBe('_blank')
  })

  it('turns Show Sensitive Media on and off for every page, also in the Mini App', async () => {
    telegram.host = fakeHost()
    const { showSensitive } = await import('../sensitive')
    showSensitive.value = false
    mockApi()
    const el = mount(SettingsView)
    const row = [...el.querySelectorAll('label')].find(
      (label) => label.textContent?.trim() === '显示敏感内容',
    )!
    const toggle = row.querySelector<HTMLInputElement>('[role=switch]')!
    expect(toggle.checked).toBe(false)
    toggle.click()
    expect(showSensitive.value).toBe(true)
    expect(localStorage.getItem('midden.showSensitive')).toBe('1')
    toggle.click()
    expect(showSensitive.value).toBe(false)
    expect(localStorage.getItem('midden.showSensitive')).toBeNull()
  })

  it('has no logout in the Mini App, which signs in on every open', () => {
    telegram.host = fakeHost()
    mockApi()
    const el = mount(SettingsView)
    expect(el.textContent).not.toContain('退出登录')
  })
})

describe('Admin Panel', () => {
  const NO_BACKUP = {
    enabled: false,
    last_heartbeat_at: null,
    stale: false,
    stale_after_minutes: null,
  }
  const api = (dev: boolean, litestream: object = NO_BACKUP) =>
    mockApi((path, request) => {
      if (path === '/instance') return { dev, litestream }
      if (path === '/instance/litestream' && request.method === 'PUT')
        return {
          ...litestream,
          ...JSON.parse(request.body!),
        }
      if (path === '/origins')
        return [
          {
            id: 'o1',
            origin: 'https://midden.test',
            created_at: '2026-01-01T00:00:00Z',
            passkeys: 1,
          },
        ]
      if (path === '/library') return { collections: 3, records: 2, running: 0 }
      if (path === '/library/delete-all')
        return { collections: 3, records: 2, running: 0 }
      return
    })

  it('holds the domains, and nothing to delete outside development', async () => {
    api(false)
    const el = mount(AdminView, { entry: 'origins' })
    await settle()
    // Its own heading names it.
    expect(titles(el)).toEqual([])
    expect(el.textContent).toContain('midden.test')
    expect(el.textContent).not.toContain('删除全部')
    const plain = mount(AdminView)
    await settle()
    expect(plain.textContent).not.toContain('删除全部')
  })

  it('offers deleting everything on a development server', async () => {
    const calls = api(true)
    const cleared = vi.fn()
    const el = mount(AdminView, { onCleared: cleared })
    await settle()
    expect(titles(el)).toEqual(['开发模式'])
    const button = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '删除全部收藏和采集记录',
    )!
    button.click()
    await settle()
    expect(el.textContent).toContain('3条收藏、2条采集记录，无法恢复。')
    const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
    input.value = '删除全部'
    input.dispatchEvent(new Event('input'))
    await settle()
    const confirm = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '永久删除',
    )!
    confirm.click()
    await settle()
    expect(
      calls.mock.calls.some(
        ([path, request]) =>
          path === '/library/delete-all' && request.method === 'POST',
      ),
    ).toBe(true)
    expect(cleared).toHaveBeenCalledOnce()
  })

  it('says so where Litestream is not configured', async () => {
    api(false)
    const el = mount(AdminView, { entry: 'backup' })
    await settle()
    expect(el.textContent).toContain('没有配置Litestream。')
  })

  it('says when the last heartbeat arrived', async () => {
    api(false, {
      enabled: true,
      last_heartbeat_at: new Date(Date.now() - 3.5 * 60_000).toISOString(),
      stale: false,
      stale_after_minutes: 20,
    })
    const el = mount(AdminView, { entry: 'backup' })
    await settle()
    expect(titles(el)).toEqual([])
    expect(el.textContent).toContain('上次心跳3分钟前')
    expect(el.querySelector('.state time')?.hasAttribute('datetime')).toBe(true)
    expect(el.textContent).toContain('20分钟')
  })

  it('says how long there has been no heartbeat', async () => {
    api(false, {
      enabled: true,
      last_heartbeat_at: null,
      stale: true,
      stale_after_minutes: 20,
    })
    const el = mount(AdminView, { entry: 'backup' })
    await settle()
    expect(el.textContent).toContain('超过20分钟没有心跳')
  })

  it('edits the heartbeat timeout', async () => {
    const calls = api(false, {
      enabled: true,
      last_heartbeat_at: null,
      stale: false,
      stale_after_minutes: 20,
    })
    const el = mount(AdminView, { entry: 'backup' })
    await settle()
    const button = (label: string) =>
      [...el.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(label),
      )!
    button('备份心跳超时').click()
    await settle()
    const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
    expect(input.value).toBe('20')
    input.value = '0'
    input.dispatchEvent(new Event('input'))
    await settle()
    el.querySelector<HTMLButtonElement>('dialog[open] [type=submit]')!.click()
    await settle()
    expect(
      el.querySelector('dialog[open] [role=alert]')?.textContent,
    ).toContain('1到1440')
    expect(calls.mock.calls.some(([p]) => p === '/instance/litestream')).toBe(
      false,
    )

    input.value = '5'
    input.dispatchEvent(new Event('input'))
    await settle()
    el.querySelector<HTMLButtonElement>('dialog[open] [type=submit]')!.click()
    await settle()
    const put = calls.mock.calls.find(([p]) => p === '/instance/litestream')!
    expect(JSON.parse(put[1].body!)).toEqual({ stale_after_minutes: 5 })
    expect(el.textContent).toContain('5分钟')
    expect(el.querySelector('dialog[open]')).toBeNull()
  })
})
