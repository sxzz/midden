import { expect, it } from 'vitest'
import { looksLikeSyntax, plainWords, wordsQuery } from './query'

it('reads the basic box as words, syntax and all', () => {
  expect(wordsQuery('  cat  dog ')).toBe('cat dog')
  expect(wordsQuery('is:repost from:@a -ad #tag OR x')).toBe(
    '"is:repost" "from:@a" "-ad" "#tag" "OR" x',
  )
  expect(looksLikeSyntax('cat dog')).toBe(false)
  for (const text of ['is:repost', 'from:@a', '-ad', '#tag', 'a OR b', '(x'])
    expect(looksLikeSyntax(text)).toBe(true)
})

it('shows a query in the basic box only when it is words', () => {
  expect(plainWords('')).toBe('')
  expect(plainWords('cat dog')).toBe('cat dog')
  expect(plainWords('"is:repost" cat')).toBe('is:repost cat')
  expect(plainWords(wordsQuery('from:@a OR'))).toBe('from:@a OR')
  for (const q of ['is:repost', 'cat OR dog', '-cat', '"two words"', '#tag'])
    expect(plainWords(q)).toBeUndefined()
})
