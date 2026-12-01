// Settings -> Admin Panel -> Users: how a user and an invite read.
import { remaining } from './tokens'
import type { AppUser, Invite } from './api'

export const roleLabels: Record<AppUser['role'], string> = {
  admin: '管理员',
  viewer: '查看者',
}

/** Summary of a user's active credentials (passkeys, sessions, tokens). */
export function waysIn(
  user: Pick<AppUser, 'passkeys' | 'sessions' | 'tokens'>,
) {
  return `${user.passkeys}个通行密钥、${user.sessions}个登录、${user.tokens}个令牌`
}

/** What revoking does to a user, stated before confirmation. */
export function revokeEffect(user: AppUser) {
  return `将删除${waysIn(user)}。`
}

/** What deleting does to a user, stated before confirmation. */
export function deleteEffect(user: AppUser) {
  return `将删除这个用户和${waysIn(user)}。`
}

/** How long an invite remains valid (e.g. 6d 23h left). */
export function inviteLeft(
  invite: Pick<Invite, 'expires_at'>,
  now = Date.now(),
) {
  const left = remaining(invite.expires_at, now)
  return left === '已过期' ? left : `剩${left}`
}
