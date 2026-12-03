// Settings -> Login Methods -> Signed-in Devices: how a session reads.
import { shortDay, shortTime } from './time'
import type { WebSession } from './api'

export const signInLabels: Record<NonNullable<WebSession['method']>, string> = {
  passkey: '通行密钥',
  telegram: 'Telegram Mini App',
  telegram_link: 'Telegram登录链接',
}

/** The device it signed in on, as the server read its user agent. */
export const deviceName = (s: Pick<WebSession, 'device'>) =>
  s.device ?? '未知设备'

/** A part of the line under its name: words, and the time they lead into. */
export interface SessionPart {
  label: string
  at?: string
  /** A day alone: the server renews last-used once a day, so that is all it knows. */
  day?: boolean
}

/** The line under its name: domain, how, last used (a day). */
export function sessionParts(s: WebSession): SessionPart[] {
  return [
    ...(s.origin ? [{ label: new URL(s.origin).host }] : []),
    ...(s.method ? [{ label: signInLabels[s.method] }] : []),
    ...(s.current
      ? []
      : [{ label: '最近使用于', at: s.last_used_at, day: true }]),
  ]
}

/**
 * The same as words, where no <time> fits (a confirmation's text), with
 * when it signed in, which the list leaves out.
 */
export function sessionDetails(s: WebSession, now = new Date()): string {
  return [...sessionParts(s), { label: '登录于', at: s.created_at }]
    .map(({ label, at, day }: SessionPart) =>
      at ? label + (day ? shortDay(at, now) : shortTime(at, { now })) : label,
    )
    .join(' · ')
}
