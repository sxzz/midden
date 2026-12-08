// The form of a custom public link's slug, as the server checks it
// (`server/src/library/shares.ts`): words of letters, digits and emoji
// joined by single `-`, 2 to 64 code points or a single emoji, NFC and
// lowercase.

// One emoji, as the server reads it: see there.
const EMOJI = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=[\uFE0F\p{Emoji_Modifier}])|[#*]\uFE0F?\u20E3)\p{Emoji_Modifier}?[\uFE0E\uFE0F]?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?`
const UNIT = String.raw`(?:[\p{L}\p{N}]\p{M}*|${EMOJI}(?:\u200D${EMOJI})*)`
const WORDS = new RegExp(`^${UNIT}+(?:-${UNIT}+)*$`, 'u')
const HAS_EMOJI = new RegExp(EMOJI, 'u')
// What may be in one at all, to name the trouble before the form.
const ALLOWED =
  /^[\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Emoji_Presentation}\u{200D}#*\u{E0020}-\u{E007F}-]*$/u
const RANDOM = /^[\w-]{24}$/
const MIN_LENGTH = 2
const MAX_LENGTH = 64
const CHARS = '只能用文字、数字、表情和 -，不能有空格、标点或其他符号'

/**
 * The spelling the server stores: NFC, lowercase where case exists; emoji
 * keep the variation selectors typed.
 */
export const normalizeSlug = (slug: string) =>
  slug.normalize('NFC').toLowerCase().normalize('NFC')

const length = (slug: string) => [...slug].length

/**
 * What is wrong with a slug being typed, checked in its normalized
 * spelling; '' when it would do.
 */
export function slugProblem(typed: string): string {
  const slug = normalizeSlug(typed)
  if (!ALLOWED.test(slug)) return CHARS
  if (slug.startsWith('-') || slug.endsWith('-')) return '不能以 - 开头或结尾'
  if (slug.includes('--')) return '- 不能连用'
  if (!WORDS.test(slug)) return CHARS
  if (length(slug) < MIN_LENGTH && !HAS_EMOJI.test(slug))
    return `至少${MIN_LENGTH}个字符，或一个表情`
  if (length(slug) > MAX_LENGTH) return `最多${MAX_LENGTH}个字符`
  return ''
}

/**
 * Whether the owner picked this slug. A random one is 24 characters of
 * base64url and never all lowercase (the server draws again), so anything
 * else is custom, including one stored under an earlier, looser form.
 */
export const isCustomSlug = (slug: string) =>
  !RANDOM.test(slug) || (!slugProblem(slug) && slug === normalizeSlug(slug))
