import { appHref, appPath } from './app-path'
import {
  isPlatformId,
  platformIdOf,
  platform as platformInfo,
  type PlatformId,
  type TextRules,
} from './platforms'
import { foldChar } from './presentation'
import { isProfileEntity } from './relations'
import { collectionHref, shareSlug } from './share'
import { customEmoji, type CustomEmoji } from './telegram'
import type { Collection, Entity } from './api'

/**
 * Post text, bios and quoted text as runs of plain text and links: the
 * addresses in it, its @mentions and its #hashtags, with the terms a search
 * found marked. An X link is shown as X shows it (`display_url`): from the
 * platform's own entities where the record kept them (a bio's
 * `raw_description`), otherwise by X's rule for its expanded address, which
 * FxTwitter already put in the post's text in place of the t.co link.
 */

export type Platform = PlatformId

/** How a stretch of text is set: Telegram's formatting entities. */
export type TextStyle =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'spoiler'
  | 'code'
  | 'pre'
  | 'blockquote'

/** One formatted stretch of a text, as the post's data keeps it. */
export interface TextEntity {
  type: string
  offset: number
  length: number
  url?: string
  /** A Telegram custom emoji's document. */
  custom_emoji_id?: string
}

export interface RichContext {
  /** Whose rules mentions and hashtags follow; neither is linked without one. */
  platform?: Platform
  /** Saved profiles' collections, by lowercased handle. */
  profiles?: ReadonlyMap<string, string>
  /** The platform's own text for a link it expanded, by the expanded address. */
  displays?: ReadonlyMap<string, string>
  /**
   * The text's own formatting and titled links (Telegram), with offsets
   * into it in UTF-16 units: applied only to the very text they describe.
   */
  entities?: { text: string; list: readonly TextEntity[] }
  /** Telegram custom emoji that are saved, by document id. */
  emoji?: ReadonlyMap<string, CustomEmoji>
}

export interface RichPart {
  text: string
  /** Where the part leads; plain text has none. */
  href?: string
  kind?: 'url' | 'mention' | 'hashtag'
  /** How the part is set, where the text's own formatting says. */
  styles?: TextStyle[]
  /** Another site's address, opened in a new tab. */
  external?: boolean
  /** A custom emoji shown as itself, its text the emoji it stands for. */
  emoji?: CustomEmoji
  /**
   * A run of plain (Unicode) emoji, set a little larger than the text
   * around it (`emojiRuns`); never in a link or code.
   */
  pictograph?: true
  mark?: boolean
  /** Where the part's source starts and ends in the text. */
  start: number
  end: number
}

// Two-letter country codes: a bare `name.jp` without a path is left as text,
// as X leaves it (twitter-text's short ccTLD rule), since `README.md` or
// `main.py` would read as one too. With a subdomain or a path it is a link.
const CC_TLDS = new Set(
  'ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw'.split(
    ' ',
  ),
)
// The generic TLDs people write without `https://`. Ones that are also file
// extensions (`.zip`, `.mov`) or words (`.name`, `.one`) are left out: with
// `https://` in front any of them is a link anyway.
const G_TLDS = new Set(
  'com net org edu gov mil int info biz pro app dev page blog shop store site online xyz top icu vip club live link art moe wiki tech cloud design studio news media social fun space website world life works gallery photo photos video tokyo asia mobi jobs travel today email fan fans'.split(
    ' ',
  ),
)
// ASCII only, so a link ends where Chinese or Japanese text (and its
// full-width punctuation) starts right after it.
const URL_CHARS = String.raw`[\w\-.~:/?#[\]@!$&'()*+,;=%]`
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
// A bare domain stands alone: never the rest of a word, an e-mail address
// (with @ or a full-width ＠) or a longer dotted name, so none is linked.
const LINK = new RegExp(
  String.raw`\bhttps?:\/\/${URL_CHARS}+|(?<![\w@＠.\-/])((?:${LABEL}\.)+)([a-z]{2,24}|xn--[a-z0-9-]{1,59})(?::\d{1,5})?(?![\w\-@＠]|\.[a-z0-9])(?:[/?#]${URL_CHARS}*)?`,
  'gi',
)
const SCHEME = /^https?:\/\//i
const WWW = /^www\./i
const HOST_END = /[/?#:]/
const HOST = /^[^/?#]*/
const TRAILING = new Set('.,:;!?\'"*')
const CLOSERS: Record<string, string> = { ')': '(', ']': '[' }
// After a letter, a digit or `&` a # is not a hashtag (`C#`, `&#39;`).
const HASHTAG = /(?<![\p{L}\p{M}\p{N}_&])[#＃]([\p{L}\p{M}\p{N}_・]+)/gu
const HAS_LETTER = /[\p{L}\p{M}]/u

const count = (text: string, char: string) => text.split(char).length - 1

/** A link without the punctuation that ends the sentence around it. */
function trimLink(url: string) {
  for (;;) {
    const last = url.at(-1) ?? ''
    const opener = CLOSERS[last]
    if (TRAILING.has(last) || (opener && count(url, opener) < count(url, last)))
      url = url.slice(0, -1)
    else return url
  }
}

/** A link's host as shown: no scheme or `www.`. */
const shownHost = (href: string) =>
  HOST.exec(href.replace(SCHEME, '').replace(WWW, ''))![0]

interface Found {
  start: number
  end: number
  href: string
  text: string
  kind: NonNullable<RichPart['kind']>
  /** A custom emoji rather than a link. */
  emoji?: CustomEmoji
}

/** X's own text for a link, unless it cuts into the host. */
function ownDisplay(context: RichContext, href: string) {
  const own = context.displays?.get(href)
  return own?.startsWith(shownHost(href)) ? own : undefined
}

function findLinks(text: string, context: RichContext): Found[] {
  const found: Found[] = []
  for (const match of text.matchAll(LINK)) {
    const source = trimLink(match[0])
    const bare = match[1] !== undefined
    if (bare) {
      const tld = match[2]!.toLowerCase()
      if (!tld.startsWith('xn--') && !G_TLDS.has(tld) && !CC_TLDS.has(tld))
        continue
      const hostOnly = source.length === match[1]!.length + match[2]!.length
      if (CC_TLDS.has(tld) && count(match[1]!, '.') === 1 && hostOnly) continue
    } else if (!source.replace(SCHEME, '').split(HOST_END, 1)[0]) continue
    const href = bare ? `https://${source}` : source
    found.push({
      start: match.index,
      end: match.index + source.length,
      href,
      kind: 'url',
      text:
        ownDisplay(context, href) ??
        rulesOf(context)?.linkText?.(href) ??
        source,
    })
  }
  return found
}

/** The rules of the text's platform, when it has one. */
const rulesOf = (context: RichContext) =>
  context.platform && platformInfo(context.platform)?.text

function hashtagHref(tag: string, rules: TextRules) {
  // A share has no search of its own; the platform's page, if any, stands in.
  if (!shareSlug.value) return appHref(`/?q=${encodeURIComponent(`#${tag}`)}`)
  return rules.hashtagURL?.(tag)
}

function findTags(text: string, context: RichContext): Found[] {
  const info = context.platform && platformInfo(context.platform)
  if (!info) return []
  const rules = info.text
  const found: Found[] = []
  for (const match of text.matchAll(rules.mention)) {
    const handle = match[1]!
    const id = context.profiles?.get(handle.toLowerCase())
    const href = id ? collectionHref(id) : info.profileURL({ username: handle })
    if (href)
      found.push({
        start: match.index,
        end: match.index + match[0].length,
        href,
        text: match[0],
        kind: 'mention',
      })
  }
  for (const match of text.matchAll(HASHTAG)) {
    if (!HAS_LETTER.test(match[1]!)) continue
    const href = hashtagHref(match[1]!, rules)
    if (!href) continue
    found.push({
      start: match.index,
      end: match.index + match[0].length,
      href,
      text: match[0],
      kind: 'hashtag',
    })
  }
  return found
}

/**
 * Which UTF-16 units of `text` a search's terms cover, folding case and
 * width as the server does (searchTerms gives them folded).
 */
export function markMask(text: string, terms: string[]): boolean[] {
  const mask = Array.from<boolean>({ length: text.length }).fill(false)
  if (!terms.length) return mask
  let folded = ''
  /** Where in `text` the character behind each unit of `folded` starts. */
  const from: number[] = []
  let at = 0
  for (const c of text) {
    const f = foldChar(c)
    folded += f
    for (let k = 0; k < f.length; k++) from.push(at)
    at += c.length
  }
  for (const term of terms)
    for (
      let i = folded.indexOf(term);
      i !== -1 && term;
      i = folded.indexOf(term, i + term.length)
    )
      for (let k = i; k < i + term.length; k++) {
        const start = from[k]!
        mask[start] = true
        if (text.codePointAt(start)! > 0xffff) mask[start + 1] = true
      }
  return mask
}

const STYLES: Record<string, TextStyle> = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  strike: 'strike',
  spoiler: 'spoiler',
  code: 'code',
  pre: 'pre',
  blockquote: 'blockquote',
}
const STYLE_ORDER = Object.values(STYLES)
/** Every combination of styles, by the bits of its number. */
const STYLE_SETS: TextStyle[][] = Array.from(
  { length: 1 << STYLE_ORDER.length },
  (_, bits) => STYLE_ORDER.filter((_style, index) => bits & (1 << index)),
)

const inText = (text: string, entity: TextEntity) =>
  Number.isInteger(entity.offset) &&
  Number.isInteger(entity.length) &&
  entity.offset >= 0 &&
  entity.length > 0 &&
  entity.offset + entity.length <= text.length

/** Which styles each UTF-16 unit of the text has, as bits; none: undefined. */
function styleMask(text: string, entities?: readonly TextEntity[]) {
  if (!entities?.length) return
  const mask = new Uint16Array(text.length)
  let any = false
  for (const entity of entities) {
    const style = STYLES[entity.type]
    if (!style || !inText(text, entity)) continue
    any = true
    const bit = 1 << STYLE_ORDER.indexOf(style)
    for (let i = entity.offset; i < entity.offset + entity.length; i++)
      mask[i]! |= bit
  }
  return any ? mask : undefined
}

/** Links the text names by a title of its own (Telegram's `text_link`). */
function titledLinks(text: string, entities?: readonly TextEntity[]): Found[] {
  const found: Found[] = []
  for (const entity of entities ?? []) {
    if (entity.type !== 'text_link' || !inText(text, entity)) continue
    const href = entity.url ?? ''
    if (!SCHEME.test(href) || !URL.canParse(href)) continue
    found.push({
      start: entity.offset,
      end: entity.offset + entity.length,
      href,
      text: text.slice(entity.offset, entity.offset + entity.length),
      kind: 'url',
    })
  }
  return found
}

/**
 * One emoji as the screen shows one: a pictograph drawn as an emoji (by
 * default, or asked for by U+FE0F, or taking a skin tone or a joiner),
 * with its skin tone, its tags (a subdivision's flag) and the emoji it
 * joins (a family); a flag (two regional indicators); a keycap. A
 * pictograph drawn as text by default (©, ™, a bare ❤) is text.
 */
const EMOJI =
  /\p{Regional_Indicator}{2}|[#*0-9]\u{FE0F}?\u{20E3}|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=[\u{FE0F}\u{200D}\p{Emoji_Modifier}]))\u{FE0F}?\p{Emoji_Modifier}?[\u{E0020}-\u{E007E}]*\u{E007F}?(?:\u{200D}\p{Extended_Pictographic}\u{FE0F}?\p{Emoji_Modifier}?)*/gu

/**
 * Where the text's emoji are, as [start, end) runs of whole emoji in
 * UTF-16 units: each is set larger than the text (`RichPart.pictograph`),
 * as the system font draws them small beside it.
 */
export function emojiRuns(text: string): [number, number][] {
  const runs: [number, number][] = []
  for (const match of text.matchAll(EMOJI)) {
    const start = match.index
    const end = start + match[0].length
    const last = runs.at(-1)
    if (last && last[1] === start) last[1] = end
    else runs.push([start, end])
  }
  return runs
}

/** The text's custom emoji that are saved (Telegram's `custom_emoji`). */
function customEmojiParts(
  text: string,
  entities?: readonly TextEntity[],
  saved?: ReadonlyMap<string, CustomEmoji>,
): Found[] {
  if (!saved?.size) return []
  return (entities ?? []).flatMap((entity) => {
    const emoji = saved.get(entity.custom_emoji_id ?? '')
    if (entity.type !== 'custom_emoji' || !emoji || !inText(text, entity))
      return []
    return [
      {
        start: entity.offset,
        end: entity.offset + entity.length,
        href: '',
        text: text.slice(entity.offset, entity.offset + entity.length),
        kind: 'url' as const,
        emoji,
      },
    ]
  })
}

/** A post's own entities, for the text they were written for. */
function textEntities(entity?: Entity): RichContext['entities'] {
  const { text, entities } = entity?.data ?? {}
  if (typeof text !== 'string' || !Array.isArray(entities)) return
  const list: TextEntity[] = []
  for (const item of entities) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const { type, offset, length, url, custom_emoji_id: emoji } = item
    if (
      typeof type === 'string' &&
      typeof offset === 'number' &&
      typeof length === 'number'
    )
      list.push({
        type,
        offset,
        length,
        ...(typeof url === 'string' ? { url } : {}),
        ...(typeof emoji === 'string' ? { custom_emoji_id: emoji } : {}),
      })
  }
  return { text, list }
}

/** The text with its links found and the terms of a search marked. */
export function richText(
  text: string,
  context: RichContext = {},
  terms: string[] = [],
): RichPart[] {
  const trailing = rulesOf(context)?.trailingLink
  if (trailing) text = text.replace(trailing, '')
  // The text's own formatting, when it is the text it was written for.
  const own =
    context.entities?.text === text ? context.entities.list : undefined
  const titled = titledLinks(text, own)
  const taken = (item: Found, others: Found[]) =>
    others.some((other) => item.start < other.end && other.start < item.end)
  const links = [
    ...titled,
    ...findLinks(text, context).filter((item) => !taken(item, titled)),
  ]
  const linked = [
    ...links,
    ...findTags(text, context).filter((item) => !taken(item, links)),
  ]
  // A custom emoji inside a link stays the link's text.
  const found = [
    ...linked,
    ...customEmojiParts(text, own, context.emoji).filter(
      (item) => !taken(item, linked),
    ),
  ].toSorted((a, b) => a.start - b.start)
  const mask = markMask(text, terms)
  const styles = styleMask(text, own)
  const styled = (at: number) =>
    styles?.[at] ? { styles: STYLE_SETS[styles[at]!]! } : {}
  const parts: RichPart[] = []
  const runs = emojiRuns(text)
  let run = 0
  const plain = (start: number, end: number) => {
    for (let i = start; i < end;) {
      // An emoji run is a part of its own: it does not end inside one.
      while (run < runs.length && runs[run]![1] <= i) run++
      const next = runs[run]
      const inRun = !!next && next[0] <= i
      const stop = inRun
        ? Math.min(next[1], end)
        : Math.min(next?.[0] ?? end, end)
      let j = i + 1
      while (j < stop && mask[j] === mask[i] && styles?.[j] === styles?.[i]) j++
      const style = styled(i)
      const code = style.styles?.some((s) => s === 'code' || s === 'pre')
      parts.push({
        text: text.slice(i, j),
        start: i,
        end: j,
        ...(mask[i] && { mark: true }),
        ...style,
        ...(inRun && !code && { pictograph: true as const }),
      })
      i = j
    }
  }
  let offset = 0
  for (const item of found) {
    if (item.start < offset) continue
    plain(offset, item.start)
    if (item.emoji) {
      parts.push({
        text: item.text,
        start: item.start,
        end: item.end,
        emoji: item.emoji,
        ...styled(item.start),
      })
      offset = item.end
      continue
    }
    parts.push({
      text: item.text,
      href: item.href,
      kind: item.kind,
      start: item.start,
      end: item.end,
      ...(appPath(item.href) === undefined && { external: true }),
      ...(mask.slice(item.start, item.end).includes(true) && { mark: true }),
      // A link is set as its first character is.
      ...styled(item.start),
    })
    offset = item.end
  }
  plain(offset, text.length)
  return parts
}

/**
 * The parts from a little before `offset`, after an ellipsis: a list row
 * starts there when a search's first match lies beyond what it shows.
 */
export function partsFrom(parts: RichPart[], offset: number): RichPart[] {
  const from = Math.max(0, offset)
  if (!from) return parts
  const kept = parts.filter((part) => part.end > from)
  const first = kept[0]
  if (first && !first.href && !first.emoji && first.start < from)
    kept[0] = {
      ...first,
      text: first.text.slice(from - first.start),
      start: from,
    }
  return [{ text: '…', start: from, end: from }, ...kept]
}

/** Links to X's own address for the bio's links, by their expanded address. */
function bioDisplays(entity?: Entity) {
  const displays = new Map<string, string>()
  const metadata = entity?.data.metadata as
    { raw_description?: { facets?: unknown } } | undefined
  const facets = metadata?.raw_description?.facets
  if (Array.isArray(facets))
    for (const facet of facets) {
      const { type, replacement, display } = (facet ?? {}) as Record<
        string,
        unknown
      >
      if (
        type === 'url' &&
        typeof replacement === 'string' &&
        typeof display === 'string' &&
        display
      )
        displays.set(replacement, display)
    }
  return displays
}

/**
 * What a collection's text links with: its platform, the profiles it saved
 * and, for a bio, X's own display text. `entity` is the one whose text is
 * shown, the collection's root by default.
 */
export function richContext(
  collection: Collection,
  entity?: Entity,
): RichContext {
  const graph = collection.graph
  const subject =
    entity ?? graph?.entities.find((item) => item.key === graph.root)
  const platform = platformIdOf(subject?.type ?? '')
  // The accounts the text's own entity mentions come first: they are who
  // its handles meant when it was written (by id, where X gave one), even
  // if another account in the graph goes by one of them now. A post kept
  // by reference brings its own (`saved_mentions`) from its saved copy.
  const own = (subject?.saved_mentions ?? []).filter(
    (item) => item.saved_collection_id,
  )
  const mentioned = new Set(
    graph?.relations
      .filter(
        (relation) =>
          relation.type === 'mentions' && relation.source === subject?.key,
      )
      .map((relation) => relation.target),
  )
  const profiles = new Map<string, string>()
  const saved = (graph?.entities ?? []).filter(
    (item) => isProfileEntity(item) && item.saved_collection_id,
  )
  for (const item of [
    ...own,
    ...saved.filter((item) => mentioned.has(item.key)),
    ...saved.filter((item) => !mentioned.has(item.key)),
  ])
    // The handle as captured, and the one the account goes by now.
    for (const handle of [item.data.username, item.current?.data.username])
      if (
        typeof handle === 'string' &&
        handle &&
        !profiles.has(handle.toLowerCase())
      )
        profiles.set(handle.toLowerCase(), item.saved_collection_id!)
  return {
    platform: isPlatformId(platform) ? platform : undefined,
    profiles,
    entities: textEntities(subject),
    emoji: customEmoji(subject),
    displays: isProfileEntity(subject) ? bioDisplays(subject) : undefined,
  }
}
