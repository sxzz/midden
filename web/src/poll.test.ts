import { describe, expect, it } from 'vitest'
import { formatShare, pollOf, pollSummary, pollView } from './poll'
import type { Collection } from './api'

const NOW = Date.parse('2026-11-25T12:00:00Z')
const HOUR = 3_600_000

const data = (
  labels: string[],
  votes: (number | undefined)[],
  extra: Record<string, unknown> = {},
) => ({
  text: '哪个？',
  poll: {
    choices: labels.map((label) => ({ label })),
    ends_at: new Date(NOW + 26 * HOUR).toISOString(),
  },
  ...Object.fromEntries(
    votes.flatMap((n, i) =>
      n === undefined ? [] : [[`poll_votes_${i + 1}`, n]],
    ),
  ),
  ...extra,
})

describe('pollView', () => {
  it('an open poll: shares of the total and the time left', () => {
    const poll = pollView(data(['A', 'B'], [25, 75]), undefined, NOW)!
    expect(poll.choices).toEqual([
      { label: 'A', votes: 25, share: 0.25, leading: false, correct: false },
      { label: 'B', votes: 75, share: 0.75, leading: false, correct: false },
    ])
    expect(poll.total).toBe(100)
    expect(poll.ended).toBe(false)
    expect(pollSummary(poll)).toBe('100 票 · 剩余1天2小时')
  })

  it('choices of the same label stay apart; numeric labels keep their order', () => {
    const poll = pollView(data(['10', '5', '10'], [7, 3, 0]), undefined, NOW)!
    expect(poll.choices.map((c) => [c.label, c.votes])).toEqual([
      ['10', 7],
      ['5', 3],
      ['10', 0],
    ])
    expect(poll.total).toBe(10)
  })

  it('an ended poll leads with its most voted choices', () => {
    const ended = { poll_final: true }
    const poll = pollView(
      data(['A', 'B', 'C'], [4, 1, 4], ended),
      undefined,
      NOW,
    )!
    expect(poll.choices.map((c) => c.leading)).toEqual([true, false, true])
    expect(pollSummary(poll)).toBe('9 票 · 已结束 · 最终结果')
  })

  it('votes read before the end, or not final yet, are not the result', () => {
    const past = {
      poll: {
        choices: [{ label: 'A' }, { label: 'B' }],
        ends_at: '2026-11-20T00:00:00Z',
      },
      poll_votes_1: 1,
      poll_votes_2: 2,
    }
    // FxTwitter says nothing on finality: a reading after the end is the result.
    expect(pollView(past, '2026-11-21T00:00:00Z', NOW)!.result).toBeUndefined()
    expect(pollSummary(pollView(past, '2026-11-21T00:00:00Z', NOW)!)).toBe(
      '3 票 · 已结束',
    )
    const early = pollView(past, '2026-11-19T00:00:00Z', NOW)!
    expect(early.result).toBe('partial')
    expect(pollSummary(early)).toBe('3 票 · 已结束 · 非最终结果')
    expect(
      pollView({ ...past, poll_final: false }, '2026-11-21T00:00:00Z', NOW)!
        .result,
    ).toBe('partial')
    // Open and live: what is left says so.
    expect(
      pollView(data(['A', 'B'], [1, 1], { poll_final: false }), undefined, NOW)!
        .result,
    ).toBeUndefined()
  })

  it('without every count, no total and no shares', () => {
    const poll = pollView(data(['A', 'B'], [3, undefined]), undefined, NOW)!
    expect(poll.total).toBeUndefined()
    expect(poll.choices.map((c) => c.share)).toEqual([0, 0])
    expect(pollSummary(poll)).toBe('剩余1天2小时')
    // No votes at all is a total of nothing, not a division by it.
    expect(
      pollView(data(['A', 'B'], [0, 0]), undefined, NOW)!.choices[0]!.share,
    ).toBe(0)
  })

  it('a Telegram poll: its question, shares of those who voted, a quiz', () => {
    // Several choices each: the shares are of the 8 who voted.
    const multiple = pollView(
      {
        poll: {
          question: '哪天去？',
          multiple: true,
          choices: [{ label: '周六' }, { label: '周日' }],
        },
        poll_votes_1: 6,
        poll_votes_2: 4,
        poll_voters: 8,
        poll_final: false,
      },
      undefined,
      NOW,
    )!
    expect(multiple).toMatchObject({
      question: '哪天去？',
      counted: true,
      total: 8,
      voters: true,
      multiple: true,
      ended: false,
    })
    expect(multiple.choices.map((c) => c.share)).toEqual([0.75, 0.5])
    expect(pollSummary(multiple)).toBe('多选 · 8 人投票')
    // Results not shown to the account: the voters alone, no shares.
    const hidden = pollView(
      {
        poll: { quiz: true, choices: [{ label: 'A' }, { label: 'B' }] },
        poll_voters: 57,
      },
      undefined,
      NOW,
    )!
    expect(hidden).toMatchObject({ counted: false, total: 57 })
    expect(hidden.choices.map((c) => [c.share, c.leading])).toEqual([
      [0, false],
      [0, false],
    ])
    expect(pollSummary(hidden)).toBe('测验 · 57 人投票')
    // A closed quiz: final, its right answer marked.
    const closed = pollView(
      {
        poll: {
          quiz: true,
          choices: [{ label: 'A', correct: true }, { label: 'B' }],
        },
        poll_votes_1: 3,
        poll_votes_2: 7,
        poll_voters: 10,
        poll_final: true,
      },
      undefined,
      NOW,
    )!
    expect(closed.choices.map((c) => [c.correct, c.leading])).toEqual([
      [true, false],
      [false, true],
    ])
    expect(pollSummary(closed)).toBe('测验 · 10 人投票 · 已结束 · 最终结果')
  })

  it('no poll, no view', () => {
    expect(pollView({ text: 'x' })).toBeUndefined()
    expect(pollView({ poll: { choices: [] } })).toBeUndefined()
  })
})

describe('pollOf', () => {
  it('reads the root post with the counts as last observed', () => {
    const collection = {
      observed_at: '2026-11-25T11:00:00Z',
      graph: {
        root: 'post',
        entities: [
          {
            key: 'post',
            type: 'x.post',
            external_id: '1',
            data: data(['A', 'B'], [1, 3]),
          },
        ],
        relations: [],
      },
    } as unknown as Collection
    expect(pollOf(collection, NOW)?.total).toBe(4)
    const profile = structuredClone(collection)
    profile.graph!.entities[0]!.type = 'x.profile'
    expect(pollOf(profile, NOW)).toBeUndefined()
  })
})

it('writes shares as X does, to a tenth of a percent', () => {
  expect(formatShare(0.625)).toBe('62.5%')
  expect(formatShare(1 / 3)).toBe('33.3%')
  expect(formatShare(0)).toBe('0%')
})
