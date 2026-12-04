// What the web app knows of each platform it shows, one record per
// platform: its name, its entity types, how its links are built, how its
// text links mentions and hashtags, and which counts it keeps. The rest of
// the app reads platforms from here instead of naming them; a new platform
// is one more record (and its own components, for what only it has).
// The server's side is `server/src/platforms/`.
// @unocss-include: the icons' classes are written here, so UnoCSS reads
// this file as it reads the components.

/** What one list shows, and what an entity type is: a post or an account. */
export type Kind = 'post' | 'profile'

export const KINDS: Kind[] = ['post', 'profile']

/** A count an entity keeps (its key in the data) and its name on the page. */
export type CountFields = readonly (readonly [key: string, label: string])[]

/** An account on a platform, as far as a link to it needs. */
export interface AccountRef {
  username?: string
  external_id?: string
}

/** A post or an account kept by reference, as far as a link to it needs. */
export interface EntityRef {
  kind: Kind
  external_id?: string
  data: Record<string, unknown>
}

/** How the platform's text links: its @mentions, #hashtags and addresses. */
export interface TextRules {
  /** A mention, with the handle as its first group (global). */
  mention: RegExp
  /** A hashtag's page on the platform, where it has one. */
  hashtagURL?: (tag: string) => string
  /** An address in the text as the platform shows it; else as written. */
  linkText?: (href: string) => string
  /** The platform's own link the text ends with, dropped from it. */
  trailingLink?: RegExp
}

export interface PlatformInfo {
  /** As in entity types (`x.post`), the query's `platform:` and the API. */
  id: string
  /** Its name in the app. */
  name: string
  /**
   * Its logo, a one-colour presetIcons class (Remix Icon), drawn beside
   * an author's handle (`PlatformIcon`).
   */
  icon: string
  /** Whether its accounts' follow lists are captured (relation filters). */
  relations: boolean
  /** The account's own page, where the platform has one for it. */
  profileURL: (account: AccountRef) => string | undefined
  /**
   * The page of a post or account kept by reference (a quote, a repost),
   * for a card whose entity has no collection here.
   */
  referenceURL?: (entity: EntityRef) => string | undefined
  /** What names such a post without text, by its id; else `动态<id>`. */
  postPlaceholder?: (externalId: string) => string | undefined
  /**
   * An account's page by its handle as typed (`@` dropped), when the
   * handle is one the platform allows: how a bare handle is captured.
   */
  handleURL: (handle: string) => string | undefined
  text: TextRules
  /** The counts each kind keeps, in the order the page lists them. */
  counts: Record<Kind, CountFields>
}

const NUMERIC_ID = /^\d+$/
/** A handle Instagram gives out: no dot at either end, nor two together. */
const INSTAGRAM_USERNAME = /^(?!.*\.\.)\w(?:[\w.]{0,28}\w)?$/
const TELEGRAM_HANDLE = /^[a-z]\w{3,31}$/i
const SCHEME = /^https?:\/\//i
const WWW = /^www\./i
const HOST = /^[^/?#]*/
/** A link to a site's root, whose `/` X leaves out. */
const ROOT_SLASH = /^([^/?#]*)\/$/
// X shows this much of a link's address, then an ellipsis.
const X_DISPLAY_LENGTH = 26

/**
 * A link as X shows it, no scheme or `www.` and about 26 characters, except
 * that the whole host always shows, however long: only the path after it
 * is cut, with an ellipsis.
 */
export function xDisplay(href: string) {
  const bare = href
    .replace(SCHEME, '')
    .replace(WWW, '')
    .replace(ROOT_SLASH, '$1')
  const host = HOST.exec(bare)![0]
  const path = bare.slice(host.length)
  if (bare.length <= X_DISPLAY_LENGTH || !path) return bare
  return `${host}${path.slice(0, Math.max(X_DISPLAY_LENGTH - host.length, 1))}…`
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

const X_HANDLE = /^\w{1,15}$/

const x = {
  id: 'x',
  name: 'X',
  icon: 'i-ri-twitter-line',
  relations: true,
  // Letters, digits and underscores, at most 15.
  handleURL: (handle) =>
    X_HANDLE.test(handle) ? `https://x.com/${handle}` : undefined,
  // By its handle, or without one by its numeric id.
  profileURL: ({ username, external_id }) =>
    username
      ? `https://x.com/${encodeURIComponent(username)}`
      : NUMERIC_ID.test(external_id || '')
        ? `https://x.com/i/user/${external_id}`
        : undefined,
  // By the id, which outlives a renamed handle.
  referenceURL: ({ kind, external_id = '', data }) =>
    NUMERIC_ID.test(external_id)
      ? `https://x.com/${kind === 'post' ? 'x/status' : 'i/user'}/${external_id}`
      : kind === 'profile' && X_HANDLE.test(text(data.username))
        ? `https://x.com/${text(data.username)}`
        : undefined,
  text: {
    // X's rule for a handle; an e-mail address is not one.
    mention: /(?<![\w@＠./!#$%&*])[@＠](\w{1,15})\b/g,
    hashtagURL: (tag) => `https://x.com/hashtag/${encodeURIComponent(tag)}`,
    linkText: xDisplay,
    // X's own link to a post's media, left at the end when it was not expanded.
    trailingLink: /\s*https?:\/\/t\.co\/\w+\s*$/,
  },
  counts: {
    // X counts these for one post, on the post itself. The two lists share
    // a `likes` key and mean different things, which is why they read
    // different entities: a post's reactions never come from its author's
    // profile.
    post: [
      ['replies', '回复'],
      ['reposts', '转发'],
      ['likes', '点赞'],
      ['bookmarks', '书签'],
      ['quotes', '引用'],
      ['views', '浏览'],
    ],
    // Here `likes` counts the posts the account liked, so the app labels it
    // as "liked" (past tense).
    profile: [
      ['followers', '关注者'],
      ['following', '正在关注'],
      ['statuses', '动态'],
      ['media_count', '媒体'],
      ['likes', '喜欢过'],
    ],
  },
} as const satisfies PlatformInfo

const INSTAGRAM_SHORTCODE = /^[\w-]{1,20}$/
const INSTAGRAM_HANDLE = /^\w[\w.]{0,29}$/

const instagram = {
  id: 'instagram',
  name: 'Instagram',
  icon: 'i-ri-instagram-line',
  relations: true,
  // Letters, digits, underscores and dots, at most 30, no dot at either
  // end nor two together.
  handleURL: (handle) =>
    INSTAGRAM_USERNAME.test(handle)
      ? `https://www.instagram.com/${handle.toLowerCase()}/`
      : undefined,
  profileURL: ({ username }) =>
    username
      ? `https://www.instagram.com/${encodeURIComponent(username)}/`
      : undefined,
  referenceURL: ({ kind, data }) => {
    if (kind === 'post') {
      const shortcode = text(data.shortcode)
      return INSTAGRAM_SHORTCODE.test(shortcode)
        ? `https://www.instagram.com/p/${shortcode}/`
        : undefined
    }
    const handle = text(data.username)
    return INSTAGRAM_HANDLE.test(handle)
      ? `https://www.instagram.com/${handle}/`
      : undefined
  },
  text: {
    mention: /(?<![\w@./])@(\w(?:[\w.]{0,28}\w)?)(?!\w|\.\w)/g,
    hashtagURL: (tag) =>
      `https://www.instagram.com/explore/tags/${encodeURIComponent(tag)}/`,
  },
  counts: {
    post: [
      ['replies', '评论'],
      ['likes', '点赞'],
    ],
    profile: x.counts.profile.slice(0, 3),
  },
} as const satisfies PlatformInfo

const threads = {
  id: 'threads',
  name: 'Threads',
  icon: 'i-ri-threads-line',
  // No follow lists are captured for Threads.
  relations: false,
  // Threads usernames are Instagram's.
  handleURL: (handle) =>
    INSTAGRAM_USERNAME.test(handle)
      ? `https://www.threads.com/@${handle.toLowerCase()}`
      : undefined,
  profileURL: ({ username }) =>
    username
      ? `https://www.threads.com/@${encodeURIComponent(username)}`
      : undefined,
  // A post by its shortcode, which Threads sends on to its author's page.
  referenceURL: ({ kind, data }) => {
    if (kind === 'post') {
      const shortcode = text(data.shortcode)
      return INSTAGRAM_SHORTCODE.test(shortcode)
        ? `https://www.threads.com/t/${shortcode}`
        : undefined
    }
    const handle = text(data.username)
    return INSTAGRAM_HANDLE.test(handle)
      ? `https://www.threads.com/@${handle}`
      : undefined
  },
  text: {
    mention: instagram.text.mention,
    // A tag's posts, as Threads' search lists them.
    hashtagURL: (tag) =>
      `https://www.threads.com/search?q=${encodeURIComponent(tag)}&serp_type=tags`,
  },
  counts: {
    post: [
      ['replies', '回复'],
      ['reposts', '转发'],
      ['quotes', '引用'],
      ['likes', '点赞'],
    ],
    profile: x.counts.profile.slice(0, 2),
  },
} as const satisfies PlatformInfo

/** A Telegram post's id: its channel's and the message's. */
const TELEGRAM_POST = /^(\d+):(\d+)$/

const telegram = {
  id: 'telegram',
  name: 'Telegram',
  icon: 'i-ri-telegram-2-line',
  // A letter, then letters, digits and underscores: 4 to 32 in all, as
  // the server reads a t.me link.
  handleURL: (handle) =>
    TELEGRAM_HANDLE.test(handle) ? `https://t.me/${handle}` : undefined,
  // A channel has subscribers, whom nobody can list.
  relations: false,
  // A channel: by its username, or for a private one by its id.
  profileURL: ({ username, external_id }) =>
    username
      ? `https://t.me/${encodeURIComponent(username)}`
      : NUMERIC_ID.test(external_id || '')
        ? `https://t.me/c/${external_id}`
        : undefined,
  // A post (the one a reply replies to) by its channel's id and its own.
  referenceURL: ({ kind, external_id = '' }) => {
    const post = kind === 'post' ? TELEGRAM_POST.exec(external_id) : null
    return post ? `https://t.me/c/${post[1]}/${post[2]}` : undefined
  },
  // By its number in the channel.
  postPlaceholder: (externalId) => {
    const post = TELEGRAM_POST.exec(externalId)
    return post ? `动态 #${post[2]}` : undefined
  },
  text: {
    // A username: a letter, then at least three more characters. Telegram
    // has no page for a hashtag.
    mention: /(?<![\w@./])@([a-z]\w{3,31})\b/gi,
  },
  counts: {
    // A channel post is seen, forwarded and commented on; its reactions are
    // shown as themselves (`PostAttachments`), each emoji with its count.
    post: [
      ['views', '浏览'],
      ['forwards', '转发'],
      ['replies', '评论'],
    ],
    profile: [['followers', '订阅者']],
  },
} as const satisfies PlatformInfo

/** The platforms, in the order the app lists them. */
export const PLATFORMS = [x, instagram, threads, telegram] as const

export type PlatformId = (typeof PLATFORMS)[number]['id']

/** The platform the app falls back to where an entity names none. */
export const DEFAULT_PLATFORM: PlatformId = 'x'

export const PLATFORM_IDS: PlatformId[] = PLATFORMS.map((p) => p.id)

const BY_ID = new Map<string, PlatformInfo>(PLATFORMS.map((p) => [p.id, p]))

export const isPlatformId = (id: string): id is PlatformId => BY_ID.has(id)

export const platform = (id: string): PlatformInfo | undefined => BY_ID.get(id)

/** The platform's name, or the id itself for one the app does not know. */
export const platformName = (id: string) => BY_ID.get(id)?.name ?? id

/** Each platform's name by its id. */
export const PLATFORM_NAMES: Record<PlatformId, string> = Object.fromEntries(
  PLATFORMS.map((p) => [p.id, p.name]),
) as Record<PlatformId, string>

/** An entity type, as `x.profile`. */
export const entityType = <P extends string, K extends Kind>(
  platform: P,
  kind: K,
): `${P}.${K}` => `${platform}.${kind}`

/** The platform part of an entity type: `x` of `x.post`. */
export const platformIdOf = (type: string) => type.split('.', 1)[0] ?? ''

/** The platform an entity type is of, if the app knows it. */
export const platformOf = (type: string) => platform(platformIdOf(type))

/** Whether an entity type is an account's; anything else reads as a post. */
export const kindOf = (type: string): Kind =>
  type.endsWith('.profile') ? 'profile' : 'post'

export type PostType = `${PlatformId}.post`
export type ProfileType = `${PlatformId}.profile`

/** Every platform's entity types of each kind. */
export const ENTITY_TYPES = {
  post: PLATFORMS.map((p) => entityType(p.id, 'post')),
  profile: PLATFORMS.map((p) => entityType(p.id, 'profile')),
} satisfies Record<Kind, string[]>

const KNOWN_TYPES: Record<Kind, Set<string>> = {
  post: new Set(ENTITY_TYPES.post),
  profile: new Set(ENTITY_TYPES.profile),
}

/** Whether an entity type is a known platform's of this kind. */
export const isEntityType = (type: string, kind: Kind) =>
  KNOWN_TYPES[kind].has(type)

/**
 * An account's own page on its platform, by its entity type (`x.profile`):
 * by its handle, or where the platform has one, by its id.
 */
export function profileURL(account: {
  type: string
  username?: string
  external_id?: string
}): string | undefined {
  return platformOf(account.type)?.profileURL(account)
}
