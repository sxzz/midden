import { randomBytes } from 'node:crypto'
import { isProviderFailure } from '../platform.ts'
import { AppError } from '#errors.ts'
import type { LoggedIn, TelegramConnector } from './api.ts'

// Signing a Telegram account in by QR code, as the web app follows it: the
// app shows each login token as a QR code, the owner scans it with the
// account's Telegram app (Settings, Devices, Link Desktop Device), and an
// account with two-step verification then asks for its password.
//
// A login lives in this process's memory only, for a few minutes. Its
// tokens are for the owner's eyes alone, and its password goes from the
// request straight to the check with Telegram: neither is logged or kept.

/** Where a login stands. */
export type LoginState =
  | 'starting'
  /** A QR code is shown, to scan. */
  | 'qr'
  /** Scanned: the account's two-step verification password is needed. */
  | 'password'
  /** The password was sent; Telegram is checking it. */
  | 'checking'
  | 'done'
  | 'failed'

/** A login as the web app shows it. */
export interface LoginView {
  id: string
  state: LoginState
  /** `tg://login?token=…`, to show as a QR code while `qr`. */
  qr_url?: string
  qr_expires_at?: string
  /** The hint the account set for its password; may be empty. */
  password_hint?: string
  /** The last password sent was not the account's. */
  password_wrong?: true
  /** Why it failed. */
  error?: string
  /** The capture account it made, once `done`. */
  account_id?: string
}

interface Login<Meta> {
  id: string
  userId: string
  meta: Meta
  state: LoginState
  qr?: { url: string; expiresAt: number }
  hint?: string
  wrong: boolean
  error?: string
  accountId?: string
  /** Takes the password the account is waiting for. */
  answer?: (password: string) => void
  abort: AbortController
  timers: ReturnType<typeof setTimeout>[]
}

export interface LoginOptions<Meta> {
  connector: TelegramConnector
  /** The application to sign in as; undefined while not configured. */
  app: () => { apiId: number; apiHash: string } | undefined
  /** What to say where there is none. */
  appMissing: string
  /**
   * Keep the account a login signed in, with what its start said of it
   * (`meta`); answers its capture account.
   */
  store: (login: LoggedIn, userId: string, meta: Meta) => { id: string }
  /** A login not finished after this long fails. */
  ttlMs?: number
  /** A finished login can be read this long. */
  keepMs?: number
}

const TTL = 5 * 60_000
const KEEP = 2 * 60_000
/** Logins under way at once; more would only be someone hammering it. */
const MAX_LOGINS = 3

export class TelegramLogins<Meta = undefined> {
  readonly #options: LoginOptions<Meta>
  readonly #logins = new Map<string, Login<Meta>>()

  constructor(options: LoginOptions<Meta>) {
    this.#options = options
  }

  /** Start a login for a user; the first QR code follows shortly. */
  start(userId: string, meta: Meta): LoginView {
    const app = this.#options.app()
    if (!app) throw new AppError('invalid_request', this.#options.appMissing)
    const running = [...this.#logins.values()].filter((login) =>
      this.#running(login),
    )
    // Starting again replaces what the same user left running.
    for (const login of running)
      if (login.userId === userId) this.#fail(login, '已重新开始登录')
    if (running.filter((login) => login.userId !== userId).length >= MAX_LOGINS)
      throw new AppError('invalid_request', '正在进行的登录太多，请稍后再试')
    const login: Login<Meta> = {
      id: randomBytes(16).toString('base64url'),
      userId,
      meta,
      state: 'starting',
      wrong: false,
      abort: new AbortController(),
      timers: [],
    }
    this.#logins.set(login.id, login)
    const expire = setTimeout(
      () => this.#fail(login, '登录已超时，请重新开始'),
      this.#options.ttlMs ?? TTL,
    )
    expire.unref()
    login.timers.push(expire)
    // Never rejects: what fails is the login's own state.
    this.#run(login, app).catch(() => {})
    return view(login)
  }

  view(id: string, userId: string): LoginView {
    return view(this.#get(id, userId))
  }

  /** Send the two-step verification password a login is waiting for. */
  password(id: string, userId: string, password: string): LoginView {
    const login = this.#get(id, userId)
    if (login.state !== 'password' || !login.answer)
      throw new AppError('invalid_request', '现在不需要密码')
    const answer = login.answer
    login.answer = undefined
    login.state = 'checking'
    answer(password)
    return view(login)
  }

  cancel(id: string, userId: string): void {
    const login = this.#get(id, userId)
    this.#fail(login, '已取消')
    this.#logins.delete(id)
  }

  /** End every login: the process is stopping. */
  close(): void {
    for (const login of this.#logins.values()) this.#fail(login, '已取消')
    this.#logins.clear()
  }

  #get(id: string, userId: string): Login<Meta> {
    const login = this.#logins.get(id)
    if (login?.userId !== userId) throw new AppError('not_found')
    return login
  }

  #running(login: Login<Meta>): boolean {
    return login.state !== 'done' && login.state !== 'failed'
  }

  async #run(
    login: Login<Meta>,
    app: { apiId: number; apiHash: string },
  ): Promise<void> {
    try {
      const signed = await this.#options.connector.login(
        app,
        {
          qr: (url, expiresAt) => {
            if (!this.#running(login)) return
            login.qr = { url, expiresAt }
            login.state = 'qr'
          },
          password: (hint, wrong) =>
            new Promise<string>((resolve, reject) => {
              if (!this.#running(login)) {
                reject(new Error('cancelled'))
                return
              }
              login.qr = undefined
              login.hint = hint
              login.wrong = wrong
              login.state = 'password'
              login.answer = resolve
              login.abort.signal.addEventListener(
                'abort',
                () => reject(new Error('cancelled')),
                { once: true },
              )
            }),
        },
        login.abort.signal,
      )
      if (!this.#running(login)) return
      login.accountId = this.#options.store(signed, login.userId, login.meta).id
      login.state = 'done'
      this.#settle(login)
    } catch (error) {
      // Only what our own failures say: never what a library may quote.
      this.#fail(
        login,
        isProviderFailure(error) || error instanceof AppError
          ? error.message
          : '登录失败，请重新开始',
      )
    }
  }

  #fail(login: Login<Meta>, message: string): void {
    if (!this.#running(login)) return
    login.state = 'failed'
    login.error = message
    login.abort.abort()
    this.#settle(login)
  }

  /** A finished login keeps nothing but its outcome, and that not long. */
  #settle(login: Login<Meta>): void {
    for (const timer of login.timers) clearTimeout(timer)
    login.timers = []
    login.qr = undefined
    login.answer = undefined
    login.hint = undefined
    const drop = setTimeout(
      () => this.#logins.delete(login.id),
      this.#options.keepMs ?? KEEP,
    )
    drop.unref()
    login.timers.push(drop)
  }
}

function view(login: Login<unknown>): LoginView {
  return {
    id: login.id,
    state: login.state,
    ...(login.state === 'qr' && login.qr
      ? {
          qr_url: login.qr.url,
          qr_expires_at: new Date(login.qr.expiresAt).toISOString(),
        }
      : {}),
    ...(login.state === 'password'
      ? {
          password_hint: login.hint ?? '',
          ...(login.wrong ? { password_wrong: true as const } : {}),
        }
      : {}),
    ...(login.error ? { error: login.error } : {}),
    ...(login.accountId ? { account_id: login.accountId } : {}),
  }
}
