// Settings -> API Tokens: how a token's permission, expiry and use read.
import { duration } from './time'
import type { ApiToken } from './api'

export const permissionLabels: Record<ApiToken['permission'], string> = {
  ro: '只读',
  rw: '读写',
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** What the token form gives: a new token's, or an edit's. */
export interface TokenForm {
  label: string
  permission: ApiToken['permission']
  /** ISO time, or null for never. */
  expires_at: string | null
}

/** Quick picks that fill the expiry picker: from now. */
export const expiryPresets = [
  { label: '1小时', ms: HOUR },
  { label: '1天', ms: DAY },
  { label: '30天', ms: 30 * DAY },
] as const

/** What a new token's picker starts at. */
export const DEFAULT_EXPIRY_MS = 30 * DAY

/** Time left, in the two largest units (e.g. 6d 23h, 45m). */
export function remaining(expiresAt: string, now = Date.now()): string {
  const left = Date.parse(expiresAt) - now
  return left > 0 ? duration(left) : '已过期'
}

/**
 * Suffix after the expiry timestamp: remaining time, or expired once past.
 * A token that never expires has no time to follow.
 */
export function expiryAfter(
  token: Pick<ApiToken, 'expires_at'>,
  now = Date.now(),
): string {
  if (!token.expires_at) return '永不过期'
  const left = remaining(token.expires_at, now)
  return left === '已过期' ? left : `过期 · 剩${left}`
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A time as a `datetime-local` field holds it: local, to the minute. */
export function localInput(at: number | Date): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** A `datetime-local` field's value as an ISO time, if it holds one. */
export function fromLocalInput(value: string): string | undefined {
  if (!value) return undefined
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString()
}

/** A token's day counts as bars: each a share of the busiest day. */
export function usageBars(days: { day: string; count: number }[]) {
  const max = Math.max(1, ...days.map((d) => d.count))
  return days.map((d) => ({ ...d, share: d.count / max }))
}
