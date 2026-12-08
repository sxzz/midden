import { describe, expect, test } from 'vitest'
import { isCustomSlug, normalizeSlug, slugKey } from './shares.ts'

describe('custom slugs', () => {
  test('letters and digits of any script, single inner dashes', () => {
    for (const slug of [
      'my-picks',
      'ab',
      '2026',
      '猫猫合集',
      'ねこ-まとめ',
      'コーヒー々',
      'кошки',
      '고양이-모음',
      'हिन्दी',
      'ไทย',
      'café-2026',
      'x'.repeat(64),
      '猫'.repeat(64),
      // Emoji: one is enough; with skin tones, ZWJ, flags, keycaps, VS16.
      '🐱',
      '猫🐱',
      '😺😺',
      '🐟-まとめ',
      '👍🏽',
      '👩‍💻',
      '🏳️‍🌈',
      '🇯🇵',
      '#️⃣',
      '1️⃣',
      '❤️',
      '©️',
      '🐱\u{FE0E}',
      '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
    ])
      expect(isCustomSlug(slug), slug).toBe(true)
  })

  test('no spaces, punctuation or symbols other than emoji, 2 to 64 long', () => {
    for (const slug of [
      '',
      'a',
      '猫',
      'x'.repeat(65),
      '猫'.repeat(65),
      '-ab',
      'ab-',
      'a--b',
      'a b',
      'a_b',
      'a.b',
      'a/b',
      '猫猫！',
      '猫・猫',
      '猫 🐱',
      '🐱-',
      'a+b',
      '$$',
      '★',
      '©',
      '™',
      '\u{200D}🐱',
      '🐱\u{200D}',
      // A combining mark cannot start a word.
      '́ab',
    ])
      expect(isCustomSlug(slug), slug).toBe(false)
  })

  test('one spelling: NFC, lowercase where the script has case', () => {
    expect(normalizeSlug('Cats')).toBe('cats')
    expect(normalizeSlug('КОШКИ')).toBe('кошки')
    expect(normalizeSlug('CAFÉ'.normalize('NFD'))).toBe('café')
    expect(normalizeSlug('が'.normalize('NFD'))).toBe('が')
    expect(normalizeSlug('猫猫合集')).toBe('猫猫合集')
    // Only the normalized spelling is a stored slug.
    expect(isCustomSlug('Cats')).toBe(false)
    expect(isCustomSlug('café')).toBe(false)
    expect(isCustomSlug(normalizeSlug('Cats'))).toBe(true)
  })

  test('variation selectors do not tell slugs apart; skin tones and ZWJ do', () => {
    expect(slugKey('🐱\u{FE0F}')).toBe(slugKey('🐱'))
    expect(slugKey('🐱\u{FE0E}-ねこ')).toBe('🐱-ねこ')
    expect(slugKey('❤️')).toBe('❤')
    expect(slugKey('👍🏽')).not.toBe(slugKey('👍'))
    expect(slugKey('👩‍💻')).not.toBe(slugKey('👩💻'))
    // Stored as typed.
    expect(normalizeSlug('🐱\u{FE0F}-Cats')).toBe('🐱\u{FE0F}-cats')
  })

  test('a random slug never looks custom unless all lowercase', () => {
    // Base64url with an uppercase letter or `_` is never custom, so random
    // slugs (which `randomSlug` keeps out of the custom form) stay apart.
    expect(isCustomSlug('AbCdEfGhIjKlMnOpQrStUv_-')).toBe(false)
    expect(isCustomSlug('AbCdEfGhIjKlMnOpQrStUvWx')).toBe(false)
    // The rare all-lowercase draw is what `randomSlug` draws again.
    expect(isCustomSlug('abcdefghijklmnopqrstuvwx')).toBe(true)
  })
})
