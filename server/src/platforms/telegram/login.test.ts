import { afterEach, describe, expect, test, vi } from 'vitest'
import { TelegramLogins, type LoginView } from './login.ts'
import { APP, FakeTelegram, SELF } from './test-fixtures.ts'
import type { LoggedIn } from './api.ts'

const USER = 'user-1'

function setup(options: { app?: boolean; ttlMs?: number } = {}) {
  const telegram = new FakeTelegram()
  const stored: { login: LoggedIn; userId: string; meta: string }[] = []
  const logins = new TelegramLogins<string>({
    connector: telegram,
    app: () => (options.app === false ? undefined : APP),
    appMissing: '先配置应用',
    store: (login, userId, meta) => {
      stored.push({ login, userId, meta })
      return { id: `account-${stored.length}` }
    },
    ...(options.ttlMs ? { ttlMs: options.ttlMs } : {}),
  })
  /** Poll as the web app does, until the login is in one of these states. */
  const until = async (id: string, ...states: LoginView['state'][]) => {
    for (let i = 0; i < 200; i++) {
      const view = logins.view(id, USER)
      if (states.includes(view.state)) return view
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`never ${states.join('/')}`)
  }
  return { telegram, logins, stored, until }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('signing in by QR code', () => {
  test('shows a code, then keeps the account once it is scanned', async () => {
    const { logins, stored, until } = setup()
    const started = logins.start(USER, 'shared')
    // The first token arrives with the start, or right after it.
    const shown =
      started.state === 'qr' ? started : await until(started.id, 'qr', 'done')
    if (shown.state === 'qr') {
      expect(shown.qr_url).toMatch(/^tg:\/\/login\?token=[\w-]+$/)
      expect(Date.parse(shown.qr_expires_at!)).toBeGreaterThan(Date.now())
    }
    const done = await until(started.id, 'done')
    expect(done).toEqual({
      id: started.id,
      state: 'done',
      account_id: 'account-1',
    })
    expect(stored).toEqual([
      {
        login: {
          credential: { session: 'fixture-session', ...APP },
          self: SELF,
        },
        userId: USER,
        meta: 'shared',
      },
    ])
  })

  test('asks for the two-step verification password, again when it is wrong', async () => {
    const { telegram, logins, stored, until } = setup()
    telegram.login_ = { password: 'correct horse', hint: 'a horse' }
    const { id } = logins.start(USER, 'shared')
    expect(await until(id, 'password')).toEqual({
      id,
      state: 'password',
      password_hint: 'a horse',
    })
    expect(logins.password(id, USER, 'wrong').state).toBe('checking')
    // Asked for once more, saying the last one was not it.
    expect(await until(id, 'password')).toMatchObject({ password_wrong: true })
    expect(() => logins.password(id, 'someone-else', 'x')).toThrow()
    logins.password(id, USER, 'correct horse')
    const done = await until(id, 'done')
    expect(done.account_id).toBe('account-1')
    // Nothing a view gives out holds a password or a session.
    expect(JSON.stringify(done)).not.toMatch(/horse|fixture-session/)
    expect(stored).toHaveLength(1)
    expect(() => logins.password(id, USER, 'again')).toThrow('现在不需要密码')
  })

  test('says what to configure without an application', () => {
    const { telegram, logins } = setup({ app: false })
    expect(() => logins.start(USER, 'shared')).toThrow('先配置应用')
    expect(telegram.logins).toBe(0)
  })

  test('fails with what Telegram refused', async () => {
    const { telegram, logins, stored, until } = setup()
    telegram.login_ = { refuse: 'API_ID_INVALID' }
    const { id } = logins.start(USER, 'shared')
    expect(await until(id, 'failed')).toEqual({
      id,
      state: 'failed',
      error:
        'Telegram 不接受这个 api_id 或 api_hash，请在「设置 → Telegram」检查',
    })
    expect(stored).toEqual([])
  })

  test("a login is its own user's, and cancelling ends it", async () => {
    const { telegram, logins, stored, until } = setup()
    telegram.login_ = { password: 'p' }
    const { id } = logins.start(USER, 'shared')
    await until(id, 'password')
    expect(() => logins.view(id, 'someone-else')).toThrow()
    expect(() => logins.cancel(id, 'someone-else')).toThrow()
    logins.cancel(id, USER)
    expect(() => logins.view(id, USER)).toThrow()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stored).toEqual([])
  })

  test('starting again replaces the login left running', async () => {
    const { telegram, logins, until } = setup()
    telegram.login_ = { password: 'p' }
    const first = logins.start(USER, 'shared')
    await until(first.id, 'password')
    const second = logins.start(USER, 'shared')
    expect(logins.view(first.id, USER)).toMatchObject({
      state: 'failed',
      error: '已重新开始登录',
    })
    await until(second.id, 'password')
  })

  test('a login nobody finishes times out', async () => {
    const { telegram, logins, until } = setup({ ttlMs: 30 })
    telegram.login_ = { password: 'p' }
    const { id } = logins.start(USER, 'shared')
    expect(await until(id, 'failed')).toMatchObject({
      error: '登录已超时，请重新开始',
    })
  })
})
