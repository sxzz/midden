import { expect, it } from 'vitest'
import { isCustomSlug, normalizeSlug, slugProblem } from './slug'

it('takes letters and digits of any script with single inner dashes', () => {
  for (const slug of [
    'my-picks',
    'ab',
    '猫猫合集',
    'ねこ-まとめ',
    'кошки',
    '고양이',
    'हिन्दी',
    '猫'.repeat(64),
    '🐱',
    '🐱\u{FE0F}',
    '猫猫-🐟',
    '👍🏽',
    '👩‍💻',
    '🇯🇵',
    '#️⃣',
  ])
    expect(slugProblem(slug), slug).toBe('')
  for (const slug of ['a b', 'a_b', 'a.b', '猫・猫', '猫 🐱', '$$', '★★', '™'])
    expect(slugProblem(slug), slug).toBe(
      '只能用文字、数字、表情和 -，不能有空格、标点或其他符号',
    )
  expect(slugProblem('a--b')).toBe('- 不能连用')
  expect(slugProblem('猫-')).toBe('不能以 - 开头或结尾')
  expect(slugProblem('猫')).toBe('至少2个字符，或一个表情')
  expect(slugProblem('猫'.repeat(65))).toBe('最多64个字符')
})

it('checks the spelling the server stores: NFC and lowercase', () => {
  expect(normalizeSlug('Cats')).toBe('cats')
  expect(normalizeSlug('КОШКИ')).toBe('кошки')
  expect(normalizeSlug('が'.normalize('NFD'))).toBe('が')
  expect(slugProblem('My-Picks')).toBe('')
})

it('tells a custom slug from a random one', () => {
  expect(isCustomSlug('AbCdEfGhIjKlMnOpQrStUv_-')).toBe(false)
  expect(isCustomSlug('猫猫合集')).toBe(true)
  expect(isCustomSlug('my-picks')).toBe(true)
  expect(isCustomSlug('abcdefghijklmnopqrstuvwx')).toBe(true)
  // Stored under the earlier form, before single dashes.
  expect(isCustomSlug('my--picks')).toBe(true)
})
