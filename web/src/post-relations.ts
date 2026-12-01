import {
  authoredBy,
  authorIdentity,
  isPostEntity,
  isProfileEntity,
  type RelationAuthor,
} from './relations'
import { richContext, richText, type RichPart } from './rich-text'
import { collectionHref } from './share'
import type { Asset, Collection } from './api'

// A post's quote and repost relations as cards: the post it quotes or
// reposts (outgoing), and the posts and accounts that quote or repost it
// (incoming). PostRelations draws them; the post's page heads the incoming
// ones with their counts (`incomingTitle`).

const INSTAGRAM_SHORTCODE = /^[\w-]{1,20}$/
const INSTAGRAM_HANDLE = /^\w[\w.]{0,29}$/
const NUMERIC_ID = /^\d+$/
const X_HANDLE = /^\w{1,15}$/

export interface RelationCard {
  key: string
  type: 'quoted' | 'reposted'
  outgoing: boolean
  assets: Asset[]
  collectionId?: string
  /**
   * A list row's context line: its icon and what the card is to the post.
   * Empty for an incoming card, which only the post's page shows.
   */
  icon: string
  label: string
  text: string
  /** A post's text with its links. */
  parts: RichPart[]
  /** The text's language, when it is the saved post's own. */
  lang?: string
  href: string
  external: boolean
  author?: RelationAuthor
  /** A profile card's own account, shown inside its link. */
  account?: RelationAuthor
  published: string
}

/** One account seen twice: the first sighting wins, the second fills gaps. */
function fillAccount(first?: RelationAuthor, second?: RelationAuthor) {
  if (!first || !second) return first ?? second
  return {
    name: first.name ?? second.name,
    handle: first.handle ?? second.handle,
    avatar: first.avatar ?? second.avatar,
    href: first.href ?? second.href,
    protected: first.protected || second.protected,
    lang: first.lang ?? second.lang,
  }
}

export function relationCards(
  collection: Collection,
  {
    compact = false,
    captured = false,
  }: {
    /** A list row: only what the post itself quotes or reposts. */
    compact?: boolean
    /** Show authors as the capture recorded them. */
    captured?: boolean
  } = {},
): RelationCard[] {
  const graph = collection.graph
  if (!graph) return []
  const root = graph.entities.find((entity) => entity.key === graph.root)
  if (!isPostEntity(root)) return []
  const candidates = graph.relations.flatMap((relation) => {
    if (relation.type !== 'quoted' && relation.type !== 'reposted') return []
    const outgoing = relation.source === graph.root
    if (!outgoing && (compact || relation.target !== graph.root)) return []
    const entity = graph.entities.find(
      (item) => item.key === (outgoing ? relation.target : relation.source),
    )
    // A quoted or reposted post carries its own author inside the graph.
    return entity
      ? [
          {
            type: relation.type,
            entity,
            outgoing,
            author: authorIdentity(authoredBy(graph, entity.key), captured),
          },
        ]
      : []
  })
  candidates.push(
    ...(compact ? [] : (collection.incoming_relations ?? [])).map(
      (relation) => ({
        ...relation,
        outgoing: false,
        // The live relation is the only place an incoming author is recorded.
        author: authorIdentity(relation.author, captured),
      }),
    ),
  )
  const cards = new Map<string, RelationCard>()
  for (const { type, entity, outgoing, author } of candidates) {
    if (type !== 'quoted' && type !== 'reposted') continue
    const postLink = isPostEntity(entity)
    if (
      !postLink &&
      (!isProfileEntity(entity) || outgoing || type !== 'reposted')
    )
      continue
    const externalId = entity.external_id || ''
    const handle =
      typeof entity.data.username === 'string' ? entity.data.username : ''
    const externalURL = entity.type.startsWith('instagram.')
      ? postLink &&
        typeof entity.data.shortcode === 'string' &&
        INSTAGRAM_SHORTCODE.test(entity.data.shortcode)
        ? `https://www.instagram.com/p/${entity.data.shortcode}/`
        : !postLink && INSTAGRAM_HANDLE.test(handle)
          ? `https://www.instagram.com/${handle}/`
          : ''
      : NUMERIC_ID.test(externalId)
        ? `https://x.com/i/${postLink ? 'web/status' : 'user'}/${externalId}`
        : !postLink && X_HANDLE.test(handle)
          ? `https://x.com/${handle}`
          : ''
    const href = entity.saved_collection_id
      ? collectionHref(entity.saved_collection_id)
      : externalURL
    if (!href) continue
    // A quoted or reposted post is kept by reference; its saved collection
    // says what it is, otherwise only the link remains.
    const text =
      (typeof entity.data.text === 'string' ? entity.data.text.trim() : '') ||
      entity.saved_text?.trim() ||
      entity.saved_summary?.trim() ||
      ''
    const name =
      typeof entity.data.name === 'string' ? entity.data.name.trim() : ''
    const key = `${outgoing ? 'out' : 'in'}:${type}:${entity.type}:${externalId || entity.saved_collection_id || entity.key}`
    // A profile card is its own account, so it never repeats an attribution.
    const attribution = postLink ? author : undefined
    const published =
      postLink && typeof entity.data.published_at === 'string'
        ? entity.data.published_at
        : ''
    const external = !entity.saved_collection_id
    // Only a list row says what a card is; the post's page shows none.
    const [icon, kind] = outgoing
      ? type === 'quoted'
        ? ['↘', '引用了这条帖子']
        : ['↻', '转发了这条帖子']
      : ['', '']
    const prior = cards.get(key)
    const account = postLink ? undefined : authorIdentity(entity, captured)
    // A live incoming relation can supply the saved link missing in an older snapshot.
    if (prior && (!prior.external || !entity.saved_collection_id)) {
      prior.author ??= attribution
      prior.account = fillAccount(prior.account, account)
      if (!prior.published && published) {
        prior.published = published
      }
      continue
    }
    cards.set(key, {
      type,
      outgoing,
      assets: postLink ? entity.assets || [] : [],
      collectionId: entity.saved_collection_id,
      author: attribution ?? prior?.author,
      account: fillAccount(account, prior?.account),
      published: published || prior?.published || '',
      key,
      icon,
      // Where the link leads belongs with its kind, not in a footer of its own.
      label:
        kind && external
          ? `${kind} · 在${entity.type.startsWith('instagram.') ? 'Instagram' : 'X'}`
          : kind,
      text: postLink
        ? text || `帖子${externalId}`
        : name || (handle ? `@${handle}` : `账号${externalId}`),
      // A placeholder (e.g. post ID fallback) is plain text.
      parts: postLink
        ? richText(
            text || `帖子${externalId}`,
            text ? richContext(collection, entity) : {},
          )
        : [],
      lang: postLink && text ? entity.saved_lang : undefined,
      href,
      external,
    })
  }
  return [...cards.values()]
}

/**
 * The heading of the posts and accounts that quote or repost a post: only
 * the counts (「3条引用 · 2次转发」), quotes first, or nothing without any.
 * An account that reposted counts as one repost, as a reposting post does.
 */
export function incomingTitle(cards: readonly RelationCard[]): string {
  const incoming = cards.filter((card) => !card.outgoing)
  const quotes = incoming.filter((card) => card.type === 'quoted').length
  const reposts = incoming.length - quotes
  return [quotes && `${quotes}条引用`, reposts && `${reposts}次转发`]
    .filter(Boolean)
    .join(' · ')
}
