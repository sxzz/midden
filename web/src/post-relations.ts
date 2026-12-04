import { withoutArticleLink } from './article'
import { platformOf } from './platforms'
import { pollView, type PollView } from './poll'
import {
  authoredBy,
  authorIdentity,
  isPostEntity,
  isProfileEntity,
  type RelationAuthor,
} from './relations'
import { richContext, richText, type RichPart } from './rich-text'
import { collectionHref } from './share'
import type { Asset, Collection, Entity } from './api'

// The markers a summary ends with, one per media item.
const MEDIA_MARKERS = /(?:\[图片\]|\[视频\])+$/u

/**
 * Cards nest this deep under a post, its own quote's card counted as 1, as
 * the server reads them (`MAX_QUOTE_DEPTH`): the deepest says only that
 * there is more (`more`), linking to its post.
 */
export const MAX_NESTED = 3

// A post's quote and repost relations as cards: the post it quotes or
// reposts (outgoing), and the posts and accounts that quote or repost it
// (incoming). PostRelations draws them; the post's page heads the incoming
// ones with their counts (`incomingTitle`). A Telegram post's reply is one
// too: the post it replies to, drawn above its text. The channel posts
// that forward a post are its reposts. A post's author's own thread
// around it (`thread`, Threads') is drawn as posts above and below it, in
// order (`threadCards`, PostThread).

export interface RelationCard {
  key: string
  /**
   * `embedded`: a post an X Article embeds, shown where the article does.
   * `replied`: the post a Telegram post replies to, shown above its text.
   * `thread`: a post of the author's own thread around a Threads post.
   */
  type: 'quoted' | 'reposted' | 'embedded' | 'replied' | 'thread'
  outgoing: boolean
  assets: Asset[]
  collectionId?: string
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
  /** The card's post's poll, shown in the card. */
  poll?: PollView
  /**
   * The post this card's post quotes (or, on Telegram, replies to) in
   * turn, drawn inside it as X does, down to `MAX_NESTED` cards.
   */
  nested?: RelationCard
  /**
   * The deepest card's post quotes (or replies to) one more: the card
   * links to its post, where that one shows.
   */
  more?: 'quoted' | 'replied'
}

/** What a chain of cards may not come back to: a post, a saved collection. */
const identities = (entity: Entity) => [
  `${entity.type}:${entity.external_id}`,
  ...(entity.saved_collection_id ? [entity.saved_collection_id] : []),
]

/** One account seen twice: the first sighting wins, the second fills gaps. */
function fillAccount(first?: RelationAuthor, second?: RelationAuthor) {
  if (!first || !second) return first ?? second
  return {
    name: first.name ?? second.name,
    handle: first.handle ?? second.handle,
    platform: first.platform ?? second.platform,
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
    embedded,
  }: {
    /** A list row: only what the post itself quotes or reposts. */
    compact?: boolean
    /** Show authors as the capture recorded them. */
    captured?: boolean
    /**
     * Only the post the root's article embeds by this id (an `embedded`
     * relation), or a link to it on X when the graph lacks it.
     */
    embedded?: string
  } = {},
): RelationCard[] {
  const graph = collection.graph
  if (!graph) return []
  const root = graph.entities.find((entity) => entity.key === graph.root)
  if (!isPostEntity(root)) return []
  const chain = new Set([collection.id, ...identities(root)])
  if (embedded !== undefined) {
    const entity = graph.entities.find(
      (item) =>
        isPostEntity(item) &&
        item.external_id === embedded &&
        graph.relations.some(
          (relation) =>
            relation.type === 'embedded' &&
            relation.source === graph.root &&
            relation.target === item.key,
        ),
    ) ?? {
      key: `embedded:${embedded}`,
      type: root.type,
      external_id: embedded,
      data: {},
    }
    return buildCards(
      collection,
      [
        {
          type: 'embedded',
          entity,
          outgoing: true,
          author: authorIdentity(authoredBy(graph, entity.key), captured),
        },
      ],
      captured,
      chain,
    )
  }
  const candidates: Candidate[] = graph.relations.flatMap((relation) => {
    if (
      relation.type !== 'quoted' &&
      relation.type !== 'reposted' &&
      relation.type !== 'replied' &&
      relation.type !== 'thread'
    )
      return []
    const outgoing = relation.source === graph.root
    // A list row shows the post alone, not its thread.
    if (relation.type === 'thread' && (compact || !outgoing)) return []
    // Only the post's own reply: what replies to it is not listed.
    if (relation.type === 'replied' && !outgoing) return []
    // A Telegram forward is its own copy of the post it reposts and names
    // where it came from above its text (PostOrigin): no card repeats it.
    if (relation.type === 'reposted' && outgoing && root.data.forwarded_from)
      return []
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
  return buildCards(collection, candidates, captured, chain)
}

interface Candidate {
  type: string
  entity: Entity
  outgoing: boolean
  author?: RelationAuthor
}

function buildCards(
  collection: Collection,
  candidates: Candidate[],
  captured: boolean,
  /** The posts above these cards, which no card below repeats. */
  chain: ReadonlySet<string>,
  level = 1,
): RelationCard[] {
  const cards = new Map<string, RelationCard>()
  for (const { type, entity, outgoing, author } of candidates) {
    if (
      type !== 'quoted' &&
      type !== 'reposted' &&
      type !== 'embedded' &&
      type !== 'replied' &&
      type !== 'thread'
    )
      continue
    const postLink = isPostEntity(entity)
    if (
      !postLink &&
      (!isProfileEntity(entity) || outgoing || type !== 'reposted')
    )
      continue
    const externalId = entity.external_id || ''
    const handle =
      typeof entity.data.username === 'string' ? entity.data.username : ''
    const href = entity.saved_collection_id
      ? collectionHref(entity.saved_collection_id)
      : platformOf(entity.type)?.referenceURL?.({
          kind: postLink ? 'post' : 'profile',
          external_id: externalId,
          data: entity.data,
        })
    if (!href) continue
    // A quoted or reposted post is kept by reference; its saved collection
    // says what it is, otherwise only the link remains.
    // A post that publishes an X Article says only the article's link;
    // its summary (「作者：[文章] 标题」) names the article instead, without
    // the author the card already shows.
    const summary = entity.saved_summary?.trim() || ''
    const named = author?.name && summary.startsWith(`${author.name}：`)
    // A saved post's own capture has the counts; the quoting one has none.
    const poll = postLink
      ? pollView(
          entity.saved_poll?.data ?? entity.data,
          entity.saved_poll?.observed_at ?? collection.observed_at,
        )
      : undefined
    const written = withoutArticleLink(
      (typeof entity.data.text === 'string' ? entity.data.text.trim() : '') ||
        entity.saved_text?.trim() ||
        '',
    )
    const text =
      written ||
      // The summary ends with a marker per media item (「[图片]」) for
      // text-only places; the card shows the media themselves.
      // A Telegram poll without text is summed up by its question, which
      // the poll itself shows.
      (poll?.question
        ? ''
        : (named ? summary.slice(author.name!.length + 1) : summary)
            .replace(MEDIA_MARKERS, '')
            .trim())
    const name =
      typeof entity.data.name === 'string' ? entity.data.name.trim() : ''
    const key = `${outgoing ? 'out' : 'in'}:${type}:${entity.type}:${externalId || entity.saved_collection_id || entity.key}`
    const placeholder =
      platformOf(entity.type)?.postPlaceholder?.(externalId) ??
      `动态${externalId}`
    // A profile card is its own account, so it never repeats an attribution.
    const attribution = postLink ? author : undefined
    const published =
      postLink && typeof entity.data.published_at === 'string'
        ? entity.data.published_at
        : ''
    const external = !entity.saved_collection_id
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
    const assets = postLink ? entity.assets || [] : []
    // A post of media or a poll alone shows them, with no stand-in for text.
    const body = text || (assets.length || poll?.question ? '' : placeholder)
    const below =
      outgoing && postLink
        ? nestedCard(collection, entity, captured, chain, level)
        : {}
    cards.set(key, {
      ...below,
      type,
      outgoing,
      assets,
      poll,
      collectionId: entity.saved_collection_id,
      author: attribution ?? prior?.author,
      account: fillAccount(account, prior?.account),
      published: published || prior?.published || '',
      key,
      text: postLink
        ? body
        : name || (handle ? `@${handle}` : `账号${externalId}`),
      // A placeholder (e.g. post ID fallback) is plain text.
      parts: postLink
        ? richText(body, text ? richContext(collection, entity) : {})
        : [],
      lang: postLink && text ? entity.saved_lang : undefined,
      href,
      external,
    })
  }
  return [...cards.values()]
}

/**
 * What a card's post quotes in turn, as the server read it
 * (`saved_reference`): a card one level down, or below the deepest only
 * that there is more. A post already above on the chain ends it, so a
 * cycle of quotes never repeats one.
 */
function nestedCard(
  collection: Collection,
  entity: Entity,
  captured: boolean,
  chain: ReadonlySet<string>,
  level: number,
): Pick<RelationCard, 'nested' | 'more'> {
  const reference = entity.saved_reference
  if (!reference || !isPostEntity(reference.entity)) return {}
  const above = new Set([...chain, ...identities(entity)])
  if (identities(reference.entity).some((id) => above.has(id))) return {}
  if (level >= MAX_NESTED) return { more: reference.type }
  const [nested] = buildCards(
    collection,
    [
      {
        type: reference.type,
        entity: reference.entity,
        outgoing: true,
        author: authorIdentity(reference.entity.saved_author, captured),
      },
    ],
    captured,
    above,
    level + 1,
  )
  return nested ? { nested } : {}
}

/**
 * The author's own thread around a post, in order: the posts before it and
 * those after it, by when each was published, which the server saves with
 * each.
 */
export function threadCards(collection: Collection): {
  before: RelationCard[]
  after: RelationCard[]
} {
  const cards = relationCards(collection).filter(
    (card) => card.type === 'thread',
  )
  const root = collection.graph?.entities.find(
    (entity) => entity.key === collection.graph?.root,
  )
  const at =
    typeof root?.data.published_at === 'string' ? root.data.published_at : ''
  const time = (card: RelationCard) => Date.parse(card.published)
  const sorted = cards.toSorted((a, b) => (time(a) || 0) - (time(b) || 0))
  if (!at) return { before: [], after: sorted }
  const own = Date.parse(at)
  return {
    before: sorted.filter((card) => time(card) < own),
    after: sorted.filter((card) => !(time(card) < own)),
  }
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
