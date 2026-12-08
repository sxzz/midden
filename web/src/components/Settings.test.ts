import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaporApp, nextTick, type Component } from 'vue'
import { APIError } from '../api'
import { mockApi } from '../testing/api'
import { fakeHost } from '../testing/host'
import KeepAliveHost from '../testing/KeepAliveHost.vue'
import AdminView from './AdminView.vue'
import SettingsView from './SettingsView.vue'
import ShareList from './ShareList.vue'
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
      '界面›': '/settings/interface',
      '账号›': '/settings/account',
      '登录方式›': '/settings/login',
      'API令牌›': '/settings/tokens',
      '关于›': '/settings/about',
      '公开链接›': '/settings/shares',
      '用户›': '/settings/users',
      '域名›': '/settings/origins',
      '存储用量›': '/settings/storage',
      '后台任务›': '/settings/jobs',
      '数据库备份›': '/settings/backup',
      'Telegram›': '/settings/telegram',
    })
    // Everyone's sections, then the admin's, each group under its heading.
    const nav = el.querySelector('nav')!
    expect(
      [...nav.children]
        .filter((child) => child.matches('h2, a'))
        .map((child) =>
          child.matches('h2') ? `# ${child.textContent?.trim()}` : '·',
        )
        .join(''),
    ).toBe('# 通用·····# 管理·······')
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
    expect(Object.values(links(el))).toEqual(['/settings/jobs'])
    expect(el.querySelector('mark')?.textContent).toBe('任务')
    expect(el.textContent).not.toContain('退出登录')
    input.value = '没有这一项'
    input.dispatchEvent(new Event('input'))
    await settle()
    expect(el.textContent).toContain('没有找到「没有这一项」')
  })

  it('shows a line under a section’s title only where it says more', async () => {
    route.params = { section: 'jobs' }
    mockApi()
    const el = mount(SettingsView)
    await settle()
    expect(el.querySelector('.pane-hint')?.textContent?.trim()).toBe(
      '队列、暂停与限流',
    )
    unmount()
    route.params = { section: 'account' }
    const account = mount(SettingsView)
    await settle()
    expect(account.querySelector('.pane-hint')).toBeNull()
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
    const el = mount(AdminView, { page: 'origins' })
    await settle()
    // Its own heading names it.
    expect(titles(el)).toEqual([])
    expect(el.textContent).toContain('midden.test')
    expect(el.textContent).not.toContain('删除全部')
    const storage = mount(AdminView, { page: 'storage' })
    await settle()
    expect(storage.textContent).not.toContain('删除全部')
  })

  it('offers deleting everything on a development server, under 存储用量', async () => {
    const calls = api(true)
    const cleared = vi.fn()
    const el = mount(AdminView, { page: 'storage', onCleared: cleared })
    await settle()
    expect(titles(el)).toContain('开发模式')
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
    const el = mount(AdminView, { page: 'backup' })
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
    const el = mount(AdminView, { page: 'backup' })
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
    const el = mount(AdminView, { page: 'backup' })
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
    const el = mount(AdminView, { page: 'backup' })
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

  describe('Telegram', () => {
    // Made-up chats.
    const CHANNEL = { id: '-1001234567890', type: 'channel', title: '存图' }
    const GROUP = {
      id: '-1009876543210',
      type: 'supergroup',
      title: '备份群',
      username: 'backup_group',
    }
    const telegramApi = (
      storage: object | null,
      put: (chat: string | null) => unknown,
      previews: (
        path: string,
        request: { method: string },
      ) => unknown = () => [],
    ) =>
      mockApi((path, request) => {
        if (path === '/instance')
          return {
            dev: false,
            litestream: NO_BACKUP,
            telegram_app: { api_id: null, api_hash: null },
            telegram_storage: storage,
          }
        if (path === '/instance/telegram-storage' && request.method === 'PUT')
          return put(JSON.parse(request.body!).chat)
        if (path.startsWith('/instance/telegram-previews'))
          return previews(path, request)
        return
      })
    const rows = (el: HTMLElement) =>
      [...el.querySelectorAll('section')]
        .find((s) => s.querySelector('h2')?.textContent?.trim() === '存图频道')!
        .querySelectorAll('button')
    const row = (el: HTMLElement, label: string) =>
      [...rows(el)].find((b) => b.textContent?.includes(label))!

    it('has no storage chat without a bot', async () => {
      telegramApi(null, () => undefined)
      const el = mount(AdminView, { page: 'telegram' })
      await settle()
      expect(el.textContent).toContain('api_hash')
      expect(titles(el)).toEqual([])
    })

    it('offers the chats the bot administers, and saves the one chosen', async () => {
      const chats = [
        { ...GROUP, can_post: true },
        { ...CHANNEL, can_post: true },
      ]
      const calls = telegramApi({ chat: null, chats }, (chat) => ({
        chat: chats.find((c) => c.id === chat) ?? null,
        chats,
      }))
      const el = mount(AdminView, { page: 'telegram' })
      // The instance, then the preview groups it shows.
      await settle()
      await settle()
      expect(titles(el)).toEqual(['存图频道', '预览群组'])
      expect([...rows(el)].map((b) => b.textContent?.trim())).toEqual([
        '不使用✓',
        '备份群群组 · @backup_group',
        '存图频道',
        '填写ID或链接›',
      ])
      row(el, '存图').click()
      await settle()
      const put = calls.mock.calls.find(
        ([p]) => p === '/instance/telegram-storage',
      )!
      expect(JSON.parse(put[1].body!)).toEqual({ chat: CHANNEL.id })
      expect(row(el, '存图').textContent).toContain('✓')
      expect(row(el, '不使用').textContent).not.toContain('✓')
    })

    it('takes an id or link, and shows why the server refused it', async () => {
      const calls = telegramApi({ chat: null, chats: [] }, (chat) => {
        if (chat === '@nope')
          throw new APIError(
            400,
            '找不到这个频道或群组：请先把机器人添加进去，并设为管理员',
          )
        return { chat: CHANNEL, chats: [] }
      })
      const el = mount(AdminView, { page: 'telegram' })
      await settle()
      row(el, '填写ID或链接').click()
      await settle()
      const input = el.querySelector<HTMLInputElement>('dialog[open] input')!
      const submit = async (value: string) => {
        input.value = value
        input.dispatchEvent(new Event('input'))
        await settle()
        el.querySelector<HTMLButtonElement>(
          'dialog[open] [type=submit]',
        )!.click()
        await settle()
      }
      await submit('@nope')
      expect(
        el.querySelector('dialog[open] [role=alert]')?.textContent,
      ).toContain('找不到这个频道或群组')
      await submit('https://t.me/c/1234567890/3')
      expect(el.querySelector('dialog[open]')).toBeNull()
      expect(
        calls.mock.calls
          .filter(([p]) => p === '/instance/telegram-storage')
          .map(([, r]) => JSON.parse(r.body!)),
      ).toEqual([{ chat: '@nope' }, { chat: 'https://t.me/c/1234567890/3' }])
      // Saved, though the bot administers no chat it learnt of.
      expect(row(el, '存图').textContent).toContain('频道')
      expect(row(el, '存图').textContent).toContain('✓')
    })

    it('lists the preview groups and removes one', async () => {
      // Made-up groups.
      const BOOKS = {
        id: '-1001111111111',
        title: '读书会',
        username: null,
        problem: null,
        added_at: '2026-01-02T03:04:05.000Z',
      }
      const TRIPS = {
        id: '-1002222222222',
        title: '旅行',
        username: 'trips',
        problem:
          'Bot 看不到成员的消息：把 Bot 设为该群管理员（不需要任何权限）。',
        added_at: '2026-01-03T03:04:05.000Z',
      }
      const calls = telegramApi(
        { chat: null, chats: [] },
        () => undefined,
        (path, request) =>
          request.method === 'DELETE' ? [TRIPS] : [BOOKS, TRIPS],
      )
      const el = mount(AdminView, { page: 'telegram' })
      // The instance, then the preview groups it shows.
      await settle()
      await settle()
      const section = () =>
        [...el.querySelectorAll('section')].find(
          (s) => s.querySelector('h2')?.textContent?.trim() === '预览群组',
        )!
      expect(section().textContent).toContain('读书会')
      expect(section().textContent).toContain('@trips')
      expect(section().textContent).toContain('Bot 看不到成员的消息')
      section()
        .querySelector<HTMLButtonElement>('[aria-label="移除读书会"]')!
        .click()
      await settle()
      const removal = calls.mock.calls.find(([, r]) => r.method === 'DELETE')!
      expect(removal[0]).toBe(`/instance/telegram-previews/${BOOKS.id}`)
      expect(section().textContent).not.toContain('读书会')
      expect(section().textContent).toContain('旅行')
    })

    it('says how to add a preview group when there is none', async () => {
      telegramApi({ chat: null, chats: [] }, () => undefined)
      const el = mount(AdminView, { page: 'telegram' })
      // The instance, then the preview groups it shows.
      await settle()
      await settle()
      expect(el.textContent).toContain('还没有群组。')
      expect(el.textContent).toContain('/preview on')
    })

    it('says when the storage chat can no longer be used', async () => {
      telegramApi(
        {
          chat: {
            ...CHANNEL,
            problem: '机器人已不在这个频道或群组中，或已不是管理员。',
          },
          chats: [],
        },
        () => ({ chat: null, chats: [] }),
      )
      const el = mount(AdminView, { page: 'telegram' })
      await settle()
      expect(el.querySelector('[role=alert]')?.textContent).toContain(
        '机器人已不在这个频道或群组中',
      )
      expect(row(el, '存图').textContent).toContain('机器人不能发送图片')
      row(el, '不使用').click()
      await settle()
      expect(el.querySelector('[role=alert]')).toBeNull()
      expect(row(el, '不使用').textContent).toContain('✓')
    })
  })
})

describe('Public links', () => {
  const BASE = `${location.origin}${import.meta.env.BASE_URL}s/`
  const shares = () => [
    {
      id: 's1',
      slug: '🐱\u{FE0F}-精选',
      target: 'folder',
      target_id: 'f1',
      name: '精选',
      kind: 'folder',
      title: '精选',
      created_at: '2026-01-02T00:00:00Z',
    },
    {
      id: 's2',
      slug: 'AbCdEfGhIjKlMnOpQrStUv_-',
      target: 'collection',
      target_id: 'c1',
      kind: 'account',
      title: '示例 @example',
      created_at: '2026-01-03T00:00:00Z',
    },
  ]

  it('lists every public link: what, where, which kind of slug, since when', async () => {
    let live = shares()
    const api = mockApi((path, request) => {
      if (path === '/shares' && request.method === 'GET') return live
      if (path === '/shares/s1' && request.method === 'DELETE') {
        live = live.filter((share) => share.id !== 's1')
        return
      }
      return []
    })
    route.params = { section: 'shares' }
    const el = mount(SettingsView)
    await settle()
    const rows = () => [...el.querySelectorAll('.share-row')]
    expect(
      rows().map((row) => row.textContent?.replaceAll(/\s+/g, ' ')),
    ).toEqual([
      expect.stringMatching(
        /^精选收藏夹.*🐱\u{FE0F}-精选自定义链接 · 创建于.* 取消公开 $/u,
      ),
      expect.stringMatching(
        /^示例 @example账号.*AbCdEfGhIjKlMnOpQrStUv_-随机链接 · 创建于/,
      ),
    ])
    expect(
      rows()[0]!.querySelector('.share-address')?.textContent?.trim(),
    ).toBe('/s/🐱\u{FE0F}-精选')
    // Opened in a new tab at its escaped address.
    const open = rows()[0]!.querySelector('a')!
    expect(open.getAttribute('href')).toBe(
      `${BASE}${encodeURIComponent('🐱\u{FE0F}-精选')}`,
    )
    expect(open.getAttribute('target')).toBe('_blank')

    // Stopped after asking.
    rows()[0]!
      .querySelector<HTMLButtonElement>('[aria-label="取消公开精选"]')!
      .click()
    await settle()
    expect(el.querySelector('dialog[open]')?.textContent).toContain(
      '取消公开精选？',
    )
    ;[...el.querySelectorAll<HTMLButtonElement>('dialog[open] button')]
      .find((b) => b.textContent?.trim() === '取消公开')!
      .click()
    await settle()
    expect(
      api.mock.calls.some(
        ([path, request]) =>
          path === '/shares/s1' && request.method === 'DELETE',
      ),
    ).toBe(true)
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
  })

  it('says where links come from when there are none', async () => {
    mockApi(() => [])
    const el = mount(ShareList)
    await settle()
    expect(el.textContent).toContain('还没有公开链接')
  })
})
