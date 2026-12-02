// A post's poll (`MessageMediaPoll`), kept as X's is: the question, the
// choices, the end time and whether it is a quiz or takes several choices
// are content, in the post's data (`poll`); each choice's votes, how many
// voted and whether the poll is closed are observations, flat beside the
// post's other counts (`poll_votes_1`…, `poll_voters`, `poll_final`), since
// a count's JSON pointer cannot index an array.
//
// A channel shows a poll's results to an account only once it has voted or
// the poll has closed: until then `results.results` is absent and only the
// number of voters is known.

import type { TL } from './api.ts'
import type { Poll } from '@midden/shared'

/** Telegram allows up to twelve choices; more are not kept. */
export const MAX_CHOICES = 12

export interface ParsedPoll {
  /** None when the poll could not be read; its warning says so. */
  poll?: Poll
  /** Each choice's votes and the voters, as the post's data keys them. */
  counts: Record<string, number>
  /** Whether the poll is closed, which makes its votes final. */
  final?: boolean
  warnings: string[]
}

export const votesKey = (position: number) => `poll_votes_${position}`

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined

/** A `TextWithEntities`' text; a plain string in older layers. */
function plain(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  const text = (value as TL | undefined)?.text
  return typeof text === 'string' ? text : undefined
}

export function readPoll(media: TL): ParsedPoll {
  const poll = media.poll
  const answers: unknown[] = Array.isArray(poll?.answers) ? poll.answers : []
  const question = plain(poll?.question)
  if (
    poll?.className !== 'Poll' ||
    question === undefined ||
    answers.length < 2
  )
    return { counts: {}, warnings: ['投票数据无效。'] }
  const warnings: string[] = []
  if (answers.length > MAX_CHOICES)
    warnings.push(`投票有${answers.length}个选项，只保存了前${MAX_CHOICES}个。`)
  if (
    media.attachedMedia ||
    answers.some((answer) => (answer as TL | undefined)?.media)
  )
    warnings.push('不支持投票中的图片或视频。')
  // Results name each choice by its option bytes, not its position.
  const results: TL[] = Array.isArray(media.results?.results)
    ? media.results.results
    : []
  const byOption = new Map(
    results
      .filter((result) => typeof result?.option === 'string')
      .map((result) => [result.option as string, result]),
  )
  const choices: Poll['choices'] = []
  const counts: Record<string, number> = {}
  for (const [index, raw] of answers.slice(0, MAX_CHOICES).entries()) {
    const answer = raw as TL | undefined
    const result =
      typeof answer?.option === 'string'
        ? byOption.get(answer.option)
        : undefined
    choices.push({
      label: plain(answer?.text) ?? '',
      ...(result?.correct === true ? { correct: true as const } : {}),
    })
    const votes = count(result?.voters)
    if (votes !== undefined) counts[votesKey(index + 1)] = votes
  }
  const voters = count(media.results?.totalVoters)
  if (voters !== undefined) counts.poll_voters = voters
  const close = count(poll.closeDate)
  return {
    poll: {
      choices,
      ...(close ? { ends_at: new Date(close * 1000).toISOString() } : {}),
      ...(question ? { question } : {}),
      ...(poll.multipleChoice === true ? { multiple: true as const } : {}),
      ...(poll.quiz === true ? { quiz: true as const } : {}),
    },
    counts,
    final: poll.closed === true,
    warnings,
  }
}
