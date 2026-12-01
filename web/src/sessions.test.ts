import { describe, expect, it } from 'vitest'
import { deviceName, sessionDetails, sessionParts } from './sessions'
import { shortTime } from './time'
import type { WebSession } from './api'

const at = (local: string) => new Date(local).getTime()

describe('Signed-in Devices', () => {
  it('reads a session: domain, how, last used (a day), signed in', () => {
    const now = new Date(at('2026-11-27T09:00'))
    const session: WebSession = {
      id: 's1',
      current: false,
      method: 'telegram',
      origin: 'https://midden.test',
      device: 'Telegram · iOS',
      created_at: '2026-11-01T08:00:00.000Z',
      last_used_at: new Date(at('2026-11-25T10:00')).toISOString(),
      expires_at: '2026-12-25T10:00:00.000Z',
    }
    expect(deviceName(session)).toBe('Telegram · iOS')
    expect(sessionParts(session).map((p) => [p.label, p.day])).toEqual([
      ['midden.test', undefined],
      ['Telegram Mini App', undefined],
      ['最近使用：', true],
      ['登录于', undefined],
    ])
    expect(sessionDetails(session, now)).toBe(
      `midden.test · Telegram Mini App · 最近使用：11-25 · 登录于${shortTime(session.created_at, { now })}`,
    )
    expect(
      sessionDetails(
        {
          ...session,
          last_used_at: new Date(at('2026-11-26T23:50')).toISOString(),
        },
        now,
      ),
    ).toContain('最近使用：昨天')
    // This one is in use now; from before the device list, nothing known.
    expect(
      sessionDetails(
        { ...session, current: true, method: null, origin: null, device: null },
        now,
      ),
    ).toBe(`登录于${shortTime(session.created_at, { now })}`)
    expect(deviceName({ device: null })).toBe('未知设备')
  })
})
