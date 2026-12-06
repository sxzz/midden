import { describe, expect, test } from 'vitest'
import { openDatabase } from '#db/client.ts'
import {
  dueMonday,
  reportWeek,
  sendWeeklyReport,
  weeklyDue,
  weeklyReport,
  type WeeklyFacts,
} from './weekly.ts'
import type { SnapshotDay } from './snapshots.ts'

const GiB = 2 ** 30
const at = (iso: string) => Date.parse(iso)

const day = (
  date: string,
  bytes: number,
  classA = 0,
  classB = 0,
): SnapshotDay => ({
  day: date,
  r2: { midden: { bytes, objects: 1, class_a: classA, class_b: classB } },
  db_bytes: null,
  thumbnail_bytes: null,
  free_bytes: null,
})

/**
 * The approved example: 33.4 万 Class A and 37.7 万 Class B in the week, and
 * 107.0 万 / 125.0 万 in the cycle from 11-21 through 12-06 (16 days). The
 * 12-07 row is the Monday's own, outside both the week and the cycle's
 * figures.
 */
const week = [
  day('2026-11-22', 0, 736_000, 873_000),
  day('2026-11-29', 93.2 * GiB),
  day('2026-11-30', 100 * GiB, 334_000, 377_000),
  day('2026-12-06', 129.1 * GiB),
  day('2026-12-07', 130 * GiB, 999_000, 999_000),
]

const facts = (overrides: Partial<WeeklyFacts> = {}): WeeklyFacts => ({
  monday: '2026-12-07',
  now: at('2026-12-07T05:00:00Z'),
  history: week,
  anchor: '2026-11-21',
  r2: true,
  dbBytes: 3.6 * GiB,
  ...overrides,
})

describe('the week of a report', () => {
  test('is due from Monday 14:00 JST (05:00 UTC) to the next Monday', () => {
    // 2026-12-07 is a Monday.
    expect(dueMonday(at('2026-12-07T04:59:59Z'))).toBe('2026-11-30')
    expect(dueMonday(at('2026-12-07T05:00:00Z'))).toBe('2026-12-07')
    expect(dueMonday(at('2026-12-10T12:00:00Z'))).toBe('2026-12-07')
    // Sunday 14:59 UTC is Sunday 23:59 JST; 15:00 UTC is Monday 00:00 JST,
    // still before 14:00.
    expect(dueMonday(at('2026-12-13T15:00:00Z'))).toBe('2026-12-07')
    expect(dueMonday(at('2026-12-14T04:59:00Z'))).toBe('2026-12-07')
    expect(dueMonday(at('2026-12-14T05:00:00Z'))).toBe('2026-12-14')
  })

  test('covers the seven UTC days before the Monday it is sent', () => {
    expect(reportWeek('2026-12-07')).toEqual({
      first: '2026-11-30',
      last: '2026-12-06',
      before: '2026-11-29',
    })
    expect(reportWeek('2027-01-04')).toEqual({
      first: '2026-12-28',
      last: '2027-01-03',
      before: '2026-12-27',
    })
  })
})

describe('the weekly report', () => {
  const lines = (text: string) => text.split('\n')

  test('words the approved text', () => {
    const text = lines(weeklyReport(facts()))
    expect(text.slice(0, 13)).toEqual([
      '存储用量周报（11-30 – 12-06）',
      '',
      'R2 Class A',
      '本周 33.4 万次，日均 16.7 万次',
      '本期（11-21 – 12-21，第 16 天）107.0 万次 / 免费 100 万',
      '',
      'R2 Class B',
      '本周 37.7 万次，日均 18.9 万次',
      '本期 125.0 万次 / 免费 1000 万',
      '',
      '存储',
      '现在 130.0 GB，其中数据库 3.6 GB',
      '本周新增 35.9 GB，日均 5.1 GB',
    ])
    expect(text[14]).toMatch(
      /^本期费用 \$4\.5\d：Class A \$4\.50(，存储 \$0\.\d\d)?$/,
    )
  })

  test('averages over the days of the week that have data', () => {
    // Two days of the seven have a row (11-30 and 12-06): 33.4 / 2.
    expect(weeklyReport(facts())).toContain('日均 16.7 万次')
    const one = weeklyReport(
      facts({ history: [day('2026-12-02', GiB, 70_000, 7_000)] }),
    )
    expect(one).toContain('本周 7.0 万次，日均 7.0 万次')
    const none = weeklyReport(
      facts({
        history: [day('2026-11-29', GiB, 5, 5), day('2026-12-07', GiB)],
      }),
    )
    expect(none).toContain('本周 0.0 万次\n')
    expect(none).not.toContain('本周 0.0 万次，日均')
  })

  test('the cycle stops at the week’s last day, and so does its count', () => {
    // 12-07's own 99.9 万 is in neither the week nor the cycle.
    const text = weeklyReport(facts())
    expect(text).toContain('第 16 天）107.0 万次')
    // The Monday that starts a new cycle still reports the old one: a
    // cycle from 11-21 ends before 12-21, so a send on 12-21 counts to 12-20.
    const next = weeklyReport(
      facts({
        monday: '2026-12-21',
        now: at('2026-12-21T05:00:00Z'),
        history: [
          day('2026-12-20', GiB, 10_000, 0),
          day('2026-12-21', GiB, 5, 0),
        ],
      }),
    )
    expect(next).toContain('本期（11-21 – 12-21，第 30 天）')
  })

  test('says 减少 for a negative week', () => {
    const text = weeklyReport(
      facts({
        history: [day('2026-11-29', 100 * GiB), day('2026-12-06', 93 * GiB)],
      }),
    )
    expect(text).toContain('本周减少 7.0 GB，日均 1.0 GB')
    expect(text).not.toContain('新增')
  })

  test('leaves the growth out without two days to compare', () => {
    const text = weeklyReport(facts({ history: [day('2026-12-06', GiB)] }))
    expect(text).toContain('现在 1.0 GB')
    expect(text).not.toContain('本周新增')
    expect(text).not.toContain('本周减少')
  })

  test('formats counts in 万: below one, and 1000 or more', () => {
    const small = weeklyReport(
      facts({ history: [day('2026-12-01', GiB, 3_000, 0)] }),
    )
    expect(small).toContain('本周 0.3 万次，日均 0.3 万次')
    expect(small).toContain('第 16 天）0.3 万次 / 免费 100 万')
    const big = weeklyReport(
      facts({ history: [day('2026-12-01', GiB, 0, 12_345_000)] }),
    )
    expect(big).toContain('本周 1234.5 万次，日均 1234.5 万次')
    expect(big).toContain('本期 1234.5 万次 / 免费 1000 万')
    expect(big).toContain('本期费用 $1.08：Class B $1.08')
  })

  test('has no cost list when nothing is billed', () => {
    const text = weeklyReport(facts({ history: [day('2026-12-01', GiB)] }))
    expect(text.endsWith('\n\n本期费用 $0.00')).toBe(true)
  })

  test('says 本月 without a billing anchor', () => {
    const text = weeklyReport(facts({ anchor: null }))
    expect(text).toContain('本月（12 月）')
    expect(text).toContain('\n本月 ')
    expect(text).toContain('本月费用')
    expect(text).not.toContain('本期')
  })

  test('without R2 analytics, says so and keeps the database', () => {
    expect(weeklyReport(facts({ r2: false }))).toBe(
      [
        '存储用量周报（11-30 – 12-06）',
        '',
        'R2 的数据暂时读不到，下面只有本机的。',
        '',
        '存储',
        '数据库 3.6 GB',
      ].join('\n'),
    )
  })
})

describe('sending the weekly report', () => {
  const send = (
    db: ReturnType<typeof openDatabase>,
    iso: string,
    sent: string[],
  ) => {
    const now = at(iso)
    return sendWeeklyReport(
      db,
      { ...facts({ now }), monday: undefined } as never,
      (text) => sent.push(text),
    )
  }

  test('once a week, also across a restart', () => {
    const db = openDatabase(':memory:')
    const sent: string[] = []
    expect(send(db, '2026-12-07T04:00:00Z', sent)).toBe(true) // last Monday's
    expect(send(db, '2026-12-07T04:30:00Z', sent)).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('（11-23 – 11-29）')

    expect(send(db, '2026-12-07T05:00:00Z', sent)).toBe(true)
    expect(sent[1]).toContain('（11-30 – 12-06）')
    // A restart is a new run over the same settings.
    expect(send(db, '2026-12-07T05:01:00Z', sent)).toBe(false)
    expect(send(db, '2026-12-13T14:00:00Z', sent)).toBe(false)
    expect(weeklyDue(db, at('2026-12-14T04:59:00Z'))).toBe(false)
    expect(weeklyDue(db, at('2026-12-14T05:00:00Z'))).toBe(true)
    expect(sent).toHaveLength(2)
  })

  test('a worker that was down at 14:00 sends when it is back, once', () => {
    const db = openDatabase(':memory:')
    const sent: string[] = []
    expect(send(db, '2026-12-09T01:00:00Z', sent)).toBe(true)
    expect(send(db, '2026-12-09T01:01:00Z', sent)).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('（11-30 – 12-06）')
  })
})
