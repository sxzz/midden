import { shallowReactive, shallowRef } from 'vue'
import { call, client, type LoginMethods, type SessionInfo } from './api'

/** What the signed-in user may do, as `GET /v1/session` says (`can`). */
export type Abilities = SessionInfo['can']
export type Role = SessionInfo['user']['role']

const ALL: Abilities = {
  capture: true,
  organize: true,
  tidy: true,
  share: true,
  delete: true,
  admin: true,
}
const NONE: Abilities = {
  capture: false,
  organize: false,
  tidy: false,
  share: false,
  delete: false,
  admin: false,
}

/**
 * What the app shows the signed-in user, by `GET /v1/session`'s `can`
 * (never by the role): a control they cannot use is not shown. The server
 * still decides every request. A development build, whose tests answer
 * the session with `{}` or 204, takes such an answer for the admin's.
 */
export const can: Readonly<Abilities> = shallowReactive({
  ...(import.meta.env.DEV ? ALL : NONE),
})
const user = shallowRef<SessionInfo['user']>()

let telegramAsked: Promise<string | undefined> | undefined
/**
 * The bot's username when the signed-in person has Telegram bound (the
 * admin's by `OWNER_TELEGRAM_ID`): asked once a session, and undefined
 * whenever it cannot be said.
 */
export function telegramBot(): Promise<string | undefined> {
  telegramAsked ??= call(client['login-methods'].$get()).then(
    (methods) => telegramOf(methods ?? undefined),
    () => undefined,
  )
  return telegramAsked
}

/** What login methods say of Telegram: the bot's username, when bound. */
function telegramOf(methods: LoginMethods | undefined): string | undefined {
  const t = methods?.telegram
  return t?.bot && (t.owner || t.binding) ? t.bot : undefined
}

/** Login methods read afresh (Settings): Telegram may be bound since. */
export function knowLoginMethods(methods: LoginMethods) {
  telegramAsked = Promise.resolve(telegramOf(methods))
}

/** Take what the server said of the session. */
export function setSession(info: Partial<SessionInfo> | undefined) {
  user.value = info?.user
  telegramAsked = undefined
  Object.assign(can, info?.can ?? (import.meta.env.DEV ? ALL : NONE))
}

/** Ask who is signed in; throws as the request does (401 when nobody). */
export async function loadSession() {
  setSession((await call(client.session.$get())) ?? undefined)
}

/** Set the signed-in user's own nickname; throws as the request does. */
export async function saveNickname(name: string) {
  setSession(await call(client.session.$patch({ json: { name } })))
}

/**
 * Who is signed in to this Midden: a user of the platform, not one of the
 * capture accounts (those belong to Captures). The rail (RailUser) shows it.
 */
export interface PlatformUser {
  name: string
  /** The second line: their role, and where they are signed in. */
  detail: string
}

const ROLES: Record<Role, string> = { admin: '管理员', user: '用户' }

export function currentUser(): PlatformUser {
  const role = user.value?.role ?? 'admin'
  return {
    name: user.value?.name ?? ROLES.admin,
    detail: `${ROLES[role]} · ${location.host}`,
  }
}

/** The signed-in user's id; '' before the session is read. */
export const myId = () => user.value?.id ?? ''

/**
 * Who started a record, captured a version or owns a watch, as the server
 * names them (`by`): a user's id and nickname now (`name` null once they
 * are deleted), or null for maintenance.
 */
export type Initiator = { id: string; name: string | null } | null

/** How an initiator reads: 「我」, a nickname, or what is left of them. */
export function initiatorName(by: Initiator): string {
  if (!by) return '系统'
  if (by.id === myId()) return '我'
  return by.name ?? '已删除的用户'
}
