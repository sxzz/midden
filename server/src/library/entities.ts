import { sql } from 'drizzle-orm'
import { HANDLE, knownAccount, pastAccountByHandle } from '#capture/identity.ts'
import { overlayMetrics } from '#capture/metrics.ts'
import { metricKey, type Metrics } from '#capture/payload.ts'
import { MAX_QUOTE_DEPTH, QUOTE_RELATIONS } from '#capture/quote-chain.ts'
import { AppError } from '#errors.ts'
import {
  applyMetrics,
  assetsByCapture,
  assetsById,
  avatarOf,
  entityView,
  head,
  iso,
  list,
  metricsOf,
  parseJson,
  type AssetView,
  type CollectionView,
  type EntityVersionView,
  type EntityView,
  type GraphView,
  type IncomingRelation,
  type Reader,
  type SavedPoll,
  type SavedReference,
} from './views.ts'

export const AUTHORED_BY = 'authored_by'

/**
 * Joins `author_ref`, `author_version` and `author` to the first entity
 * (by key) that `source` in `revision` is authored by.
 */
const authorJoins = (revision: string, source: string) => `
  LEFT JOIN revision_entities author_ref ON author_ref.revision_id = ${revision}
    AND author_ref.entity_key = (
      SELECT min(edge.target_key) FROM entity_relations edge
      WHERE edge.revision_id = ${revision} AND edge.source_key = ${source}
        AND edge.kind = '${AUTHORED_BY}')
  LEFT JOIN entity_versions author_version ON author_version.id = author_ref.entity_version_id
  LEFT JOIN entities author ON author.id = author_version.entity_id`

const AUTHOR_COLUMNS = `author.id AS author_id, author_version.id AS author_version,
  author.kind AS author_type, author.external_id AS author_external,
  author_version.data AS author_data`

/** Anything with a graph whose entities can be linked. */
interface WithGraph {
  graph?: GraphView
}

const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function graphEntities(views: readonly WithGraph[]): EntityView[] {
  return views.flatMap((view) => view.graph?.entities ?? [])
}

/**
 * What the graph's root quotes, reposts, embeds in its article, replies
 * to (a Telegram post) or has around it in its author's own thread (a
 * Threads post).
 */
function referencedPosts(graph: GraphView): Set<string> {
  return new Set(
    graph.relations
      .filter(
        (r) =>
          r.source === graph.root &&
          (r.type === 'quoted' ||
            r.type === 'reposted' ||
            r.type === 'embedded' ||
            r.type === 'replied' ||
            r.type === 'thread'),
      )
      .map((r) => r.target),
  )
}

/** The entities something in the graph is authored by, except its root. */
function graphAuthors(graph: GraphView): Set<string> {
  return new Set(
    graph.relations
      .filter((r) => r.type === AUTHORED_BY && r.target !== graph.root)
      .map((r) => r.target),
  )
}

function hasAvatar(entity: EntityView): boolean {
  return !!entity.assets?.some(
    (a) => a.purpose === 'avatar' && a.state === 'ready',
  )
}

/** The saved collection rooted at each of these entities, newest first. */
function savedRoots(r: Reader, ids: string[]) {
  return r.db.all<{ entity: string; collection: string }>(sql`
    SELECT ev.entity_id AS entity, c.id AS collection
    FROM entity_versions ev
    JOIN revision_entities re ON re.entity_version_id = ev.id AND re.is_root = 1
    JOIN revisions rv ON rv.id = re.revision_id
    JOIN collections c ON c.id = rv.collection_id
    JOIN library l ON l.collection_id = c.id
    WHERE ev.entity_id IN (SELECT value FROM json_each(${list(ids)}))
      AND rv.id = ${sql.raw(head('c.id'))}
    ORDER BY l.created_at DESC, c.id`)
}

/**
 * A profile known only by its handle (`handle:<lower case>`: a mention
 * that came without the account's id) links to the saved account that goes
 * by the handle now (or an identification found), else to the one account
 * that went by it before. Letter case never matters.
 */
function linkHandles(
  r: Reader,
  views: readonly WithGraph[],
  links: Map<string, string>,
) {
  const accounts = new Map<string, string>()
  const sources = new Map<string, string[]>()
  for (const entity of graphEntities(views)) {
    if (
      !entity.id ||
      links.has(entity.id) ||
      !entity.type.endsWith('.profile') ||
      !entity.external_id.startsWith(HANDLE)
    )
      continue
    const platform = entity.type.slice(0, entity.type.indexOf('.'))
    const handle = entity.external_id.slice(HANDLE.length)
    const key = `${entity.type}\n${handle}`
    if (!accounts.has(key)) {
      const external =
        knownAccount(r.db, platform, handle) ||
        pastAccountByHandle(r.db, platform, handle)
      const target =
        external &&
        r.db.get<{ id: string }>(sql`SELECT id FROM entities
          WHERE platform = ${platform} AND kind = ${entity.type}
            AND external_id = ${external}`)?.id
      accounts.set(key, target || '')
    }
    const target = accounts.get(key)
    if (target) sources.set(target, [...(sources.get(target) ?? []), entity.id])
  }
  if (!sources.size) return
  for (const { entity, collection } of savedRoots(r, [...sources.keys()]))
    for (const source of sources.get(entity) ?? [])
      if (!links.has(source)) links.set(source, collection)
}

/**
 * Link each entity to the saved collection about it: one whose head
 * revision is rooted at the entity, or else one an alias of the same
 * platform and external id points at, rooted at an entity of the same type;
 * an account known by its handle alone, to the account that goes by it
 * (`linkHandles`). Then add what those links make readable, including the
 * chain of quotes below a referenced post (`attachNestedReferences`).
 */
export function linkSavedEntities(
  r: Reader,
  ...views: readonly WithGraph[]
): void {
  linkEntities(r, views, true)
}

function linkEntities(
  r: Reader,
  views: readonly WithGraph[],
  nest: boolean,
): void {
  const ids = [
    ...new Set(
      graphEntities(views)
        .map((e) => e.id)
        .filter((id): id is string => !!id),
    ),
  ]
  if (!ids.length) return
  const candidates = r.db.all<{
    entity: string
    collection: string
    saved: number
    priority: number
  }>(sql`
    SELECT ev.entity_id AS entity, c.id AS collection, l.created_at AS saved,
      0 AS priority
    FROM entity_versions ev
    JOIN revision_entities re ON re.entity_version_id = ev.id AND re.is_root = 1
    JOIN revisions rv ON rv.id = re.revision_id
    JOIN collections c ON c.id = rv.collection_id
    JOIN library l ON l.collection_id = c.id
    WHERE ev.entity_id IN (SELECT value FROM json_each(${list(ids)}))
      AND rv.id = ${sql.raw(head('c.id'))}
    UNION ALL
    SELECT source.id, c.id, l.created_at, 1
    FROM entities source
    JOIN collection_identity_aliases alias
      ON alias.external_id = source.external_id AND alias.platform = source.platform
    JOIN collections c ON c.id = alias.collection_id AND c.platform = alias.platform
      AND c.kind = alias.kind AND c.object_scope = alias.object_scope
    JOIN library l ON l.collection_id = c.id
    JOIN revision_entities re ON re.revision_id = ${sql.raw(head('c.id'))} AND re.is_root = 1
    JOIN entity_versions ev ON ev.id = re.entity_version_id
    JOIN entities target ON target.id = ev.entity_id
      AND target.kind = source.kind AND target.platform = source.platform
    WHERE source.id IN (SELECT value FROM json_each(${list(ids)}))
      -- An account named by its handle may not own it any more: those are
      -- linked by who goes by it now (linkHandles), not by an old alias.
      AND NOT (source.kind LIKE '%.profile'
        AND source.external_id LIKE ${`${HANDLE}%`})`)
  candidates.sort(
    (a, b) =>
      a.priority - b.priority ||
      b.saved - a.saved ||
      byteOrder(a.collection, b.collection),
  )
  const links = new Map<string, string>()
  for (const c of candidates)
    if (!links.has(c.entity)) links.set(c.entity, c.collection)
  linkHandles(r, views, links)
  const langs = new Map(
    r.db
      .all<{ id: string; lang: string }>(
        sql`SELECT collection_id AS id, lang FROM catalog
          WHERE collection_id IN (SELECT value FROM json_each(${list([...new Set(links.values())])}))
            AND lang IS NOT NULL`,
      )
      .map((row) => [row.id, row.lang]),
  )
  for (const entity of graphEntities(views)) {
    const link = entity.id && links.get(entity.id)
    if (!link) continue
    entity.saved_collection_id = link
    const lang = langs.get(link)
    if (lang) entity.saved_lang = lang
  }
  attachSavedAvatars(r, views)
  attachSavedSummaries(r, views, nest)
  attachCurrentProfiles(r, views)
}

/**
 * A referenced account (a quoted post's author, say) is captured without
 * its avatar. When the account is saved, show the avatar of its saved
 * collection's root, never another account mentioned in that capture.
 */
function attachSavedAvatars(r: Reader, views: readonly WithGraph[]): void {
  const ids = [
    ...new Set(
      graphEntities(views)
        .filter((e) => e.saved_collection_id && !hasAvatar(e))
        .map((e) => e.saved_collection_id!),
    ),
  ]
  if (!ids.length) return
  const rows = r.db.all<{ collection: string; asset: string | null }>(sql`
    SELECT c.value AS collection, ${sql.raw(avatarOf('r', 're.entity_key'))} AS asset
    FROM json_each(${list(ids)}) c
    JOIN revisions r ON r.id = ${sql.raw(head('c.value'))}
    JOIN revision_entities re ON re.revision_id = r.id AND re.is_root = 1`)
  const assets = assetsById(
    r,
    rows.map((row) => row.asset).filter((id): id is string => !!id),
  )
  const avatars = new Map<string, AssetView>()
  for (const row of rows) {
    const asset = row.asset && assets.get(row.asset)
    if (asset) avatars.set(row.collection, asset)
  }
  for (const entity of graphEntities(views)) {
    const avatar = avatars.get(entity.saved_collection_id ?? '')
    // One only the platform has may be the entity's own avatar already.
    if (
      avatar &&
      !hasAvatar(entity) &&
      !entity.assets?.some((a) => a.id === avatar.id)
    )
      (entity.assets ??= []).push(avatar)
  }
}

/**
 * A quoted, reposted, embedded or replied-to post is kept by reference
 * only; where it
 * is saved, show what its own collection says now.
 */
function attachSavedSummaries(
  r: Reader,
  views: readonly WithGraph[],
  nest: boolean,
): void {
  const chains: Chain[] = []
  const referenced = views.flatMap((view) => {
    if (!view.graph) return []
    const keys = referencedPosts(view.graph)
    const root = view.graph.entities.find((e) => e.key === view.graph!.root)
    const found = view.graph.entities.filter(
      (e) => keys.has(e.key) && e.saved_collection_id,
    )
    for (const entity of found)
      chains.push({
        entity,
        // What the chain below may not come back to.
        seen: new Set(
          [
            root?.id,
            root?.saved_collection_id,
            entity.id,
            entity.saved_collection_id,
          ].filter((id): id is string => !!id),
        ),
      })
    return found
  })
  const saved = savedPosts(r, [
    ...new Set(referenced.map((e) => e.saved_collection_id!)),
  ])
  for (const entity of referenced) {
    const post = saved.get(entity.saved_collection_id!)
    if (!post) continue
    if (post.summary) entity.saved_summary = post.summary
    if (post.text) entity.saved_text = post.text
    if (post.author) entity.saved_author = post.author
    if (post.poll) entity.saved_poll = post.poll
    if (post.mentions.length) entity.saved_mentions = post.mentions
    if (post.assets.length) (entity.assets ??= []).push(...post.assets)
  }
  if (nest) attachNestedReferences(r, chains, 2)
}

/** A post on a chain of quotes, and the posts above it on the chain. */
interface Chain {
  entity: EntityView
  /** Entity and saved collection ids above it, and its own. */
  seen: Set<string>
  /** The post whose `saved_reference` it is. */
  parent?: EntityView
}

/**
 * Quotes nest: a referenced post that is saved shows what its own saved
 * collection quotes (or replies to, on Telegram) inside its card, read the
 * way it is (`saved_reference`), and so on down to the deepest card the
 * web shows (`MAX_QUOTE_DEPTH`, counting the post's own quote as 1). Below
 * that, only that there is more: the reference's type and id, unread, so
 * the deepest card can link to its post for the rest. A post already
 * above on the chain ends it: quotes can come round (by aliases, or a
 * platform's own loops), and the chain never repeats one.
 */
function attachNestedReferences(
  r: Reader,
  chains: readonly Chain[],
  level: number,
): void {
  const ids = [
    ...new Set(
      chains
        .map((chain) => chain.entity.saved_collection_id)
        .filter((id): id is string => !!id),
    ),
  ]
  if (!ids.length) return
  const rows = r.db.all<{
    collection: string
    type: SavedReference['type']
    id: string
    version: string
    kind: string
    external: string
    data: string
  }>(sql`
    SELECT c.value AS collection, edge.kind AS type, e.id, v.id AS version,
      e.kind, e.external_id AS external, v.data
    FROM json_each(${list(ids)}) c
    JOIN revision_entities root ON root.revision_id = ${sql.raw(head('c.value'))}
      AND root.is_root = 1
    JOIN entity_relations edge ON edge.revision_id = root.revision_id
      AND edge.source_key = root.entity_key
      AND edge.kind IN (SELECT value FROM json_each(${list([...QUOTE_RELATIONS])}))
    JOIN revision_entities target ON target.revision_id = root.revision_id
      AND target.entity_key = edge.target_key
    JOIN entity_versions v ON v.id = target.entity_version_id
    JOIN entities e ON e.id = v.entity_id
    WHERE e.kind LIKE '%.post'
    ORDER BY edge.kind, e.id`)
  const found = new Map<string, (typeof rows)[number]>()
  for (const row of rows)
    if (!found.has(row.collection)) found.set(row.collection, row)
  const below: Chain[] = []
  const graph: GraphView = { root: '', entities: [], relations: [] }
  for (const [i, chain] of chains.entries()) {
    const row = found.get(chain.entity.saved_collection_id ?? '')
    if (!row || chain.seen.has(row.id)) continue
    const deeper = level <= MAX_QUOTE_DEPTH
    const entity: EntityView = {
      ...(deeper ? { id: row.id, version_id: row.version } : {}),
      // Apart from any graph's own keys, which name authors by key.
      key: `saved_quote_${level}_${i}`,
      type: row.kind,
      external_id: row.external,
      data: deeper ? parseJson(row.data) : {},
    }
    chain.entity.saved_reference = { type: row.type, entity }
    if (!deeper) continue
    graph.entities.push(entity)
    graph.relations.push({ source: '', target: entity.key, type: row.type })
    below.push({
      entity,
      seen: new Set([...chain.seen, row.id]),
      parent: chain.entity,
    })
  }
  if (!graph.entities.length) return
  linkEntities(r, [{ graph }], false)
  const next = below.filter((chain) => {
    const saved = chain.entity.saved_collection_id
    if (!saved) return true
    // The same post saved under another identity closes the loop too.
    if (chain.seen.has(saved)) {
      delete chain.parent!.saved_reference
      return false
    }
    chain.seen.add(saved)
    return true
  })
  attachNestedReferences(r, next, level + 1)
}

export interface SavedPost {
  summary: string
  text: string
  author?: EntityView
  /** The accounts its root mentions, by handle and name. */
  mentions: EntityView[]
  assets: AssetView[]
  poll?: SavedPoll
}

const POLL_KEY = /^poll(?:_votes_\d+|_voters|_final)?$/

/** The root's poll with the counts last read, out of its other data. */
function savedPoll(row: {
  poll_data: string | null
  metrics: string | null
  type: string | null
  external: string | null
  observed_at: number
}): SavedPoll | undefined {
  if (!row.poll_data) return
  const data = overlayMetrics(
    parseJson<Record<string, unknown>>(row.poll_data),
    row.metrics
      ? parseJson<Metrics>(row.metrics)[
          metricKey({ type: row.type!, external_id: row.external! })
        ]
      : undefined,
  )
  return {
    data: Object.fromEntries(
      Object.entries(data).filter(([key]) => POLL_KEY.test(key)),
    ),
    observed_at: iso(row.observed_at),
  }
}

/**
 * Saved collections' heads: what a post shown only by reference says, who
 * wrote it and whom it mentions (linked like any graph entity), its
 * content media and its poll.
 */
export function savedPosts(
  r: Reader,
  ids: readonly string[],
): Map<string, SavedPost> {
  const out = new Map<string, SavedPost>()
  if (!ids.length) return out
  const rows = r.db.all<{
    collection: string
    summary: string | null
    text: string | null
    capture_id: string
    author_id: string | null
    author_version: string | null
    author_type: string | null
    author_external: string | null
    author_data: string | null
    author_avatar: string | null
    poll_data: string | null
    metrics: string | null
    type: string | null
    external: string | null
    observed_at: number
  }>(sql`
    SELECT c.value AS collection, r.payload ->> 'summary' AS summary,
      r.payload ->> 'text' AS text, r.capture_id, ${sql.raw(AUTHOR_COLUMNS)},
      ${sql.raw(avatarOf('r', 'author_ref.entity_key'))} AS author_avatar,
      a.observed_at, subject.kind AS type, subject.external_id AS external,
      CASE WHEN json_type(subject_version.data, '$.poll') = 'object'
        THEN subject_version.data END AS poll_data,
      -- The newest counts, even when that capture reused an older revision.
      CASE WHEN json_type(subject_version.data, '$.poll') = 'object' THEN
        (SELECT m.metrics FROM captures cap
          JOIN capture_metrics m ON m.capture_id = cap.id
          WHERE cap.collection_id = a.id AND cap.state IN ('complete', 'partial')
          ORDER BY cap.finished_at DESC, cap.id DESC LIMIT 1) END AS metrics
    FROM json_each(${list(ids)}) c
    JOIN collections a ON a.id = c.value
    JOIN revisions r ON r.id = ${sql.raw(head('c.value'))}
    LEFT JOIN revision_entities root ON root.revision_id = r.id AND root.is_root = 1
    LEFT JOIN entity_versions subject_version
      ON subject_version.id = root.entity_version_id
    LEFT JOIN entities subject ON subject.id = subject_version.entity_id
    ${sql.raw(authorJoins('r.id', 'root.entity_key'))}`)
  const authors: GraphView = { root: '', entities: [], relations: [] }
  const media = assetsByCapture(
    r,
    rows.map((row) => row.capture_id),
  )
  const mentions = new Map<string, EntityView[]>()
  for (const row of r.db.all<{
    collection: string
    id: string
    version: string
    type: string
    external: string
    data: string
  }>(sql`
    SELECT c.value AS collection, e.id, v.id AS version, e.kind AS type,
      e.external_id AS external, v.data
    FROM json_each(${list(ids)}) c
    JOIN revision_entities root ON root.revision_id = ${sql.raw(head('c.value'))}
      AND root.is_root = 1
    JOIN entity_relations edge ON edge.revision_id = root.revision_id
      AND edge.source_key = root.entity_key AND edge.kind = 'mentions'
    JOIN revision_entities target ON target.revision_id = root.revision_id
      AND target.entity_key = edge.target_key
    JOIN entity_versions v ON v.id = target.entity_version_id
    JOIN entities e ON e.id = v.entity_id
    WHERE e.kind LIKE '%.profile'`)) {
    const { username, name } = parseJson<Record<string, unknown>>(row.data)
    const mention: EntityView = {
      id: row.id,
      version_id: row.version,
      key: `saved_mention_${authors.entities.length}`,
      type: row.type,
      external_id: row.external,
      data: { username, name },
    }
    authors.entities.push(mention)
    mentions.set(row.collection, [
      ...(mentions.get(row.collection) ?? []),
      mention,
    ])
  }
  for (const row of rows) {
    const post: SavedPost = {
      summary: row.summary ?? '',
      text: row.text ?? '',
      mentions: mentions.get(row.collection) ?? [],
      assets: (media.get(row.capture_id) ?? []).filter((a) => !a.purpose),
    }
    const poll = savedPoll(row)
    if (poll) post.poll = poll
    if (row.author_id) {
      post.author = {
        id: row.author_id,
        version_id: row.author_version!,
        key: `saved_author_${authors.entities.length}`,
        type: row.author_type!,
        external_id: row.author_external!,
        data: parseJson(row.author_data),
      }
      // The avatar this capture kept, for an author with no saved profile.
      const avatar = media
        .get(row.capture_id)
        ?.find((a) => a.id === row.author_avatar)
      if (avatar) post.author.assets = [avatar]
      authors.entities.push(post.author)
      // Authorship lets the author read as its current profile.
      authors.relations.push({
        source: `saved_post_${row.collection}`,
        target: post.author.key,
        type: AUTHORED_BY,
      })
    }
    out.set(row.collection, post)
  }
  // Authors and mentions are linked and read like any graph entity, so an
  // author reads its newest saved version (a saved profile, say) as current.
  linkEntities(r, [{ graph: authors }], false)
  return out
}

/**
 * An entry keeps its author as captured, but reads with the author's
 * newest version: names, protection and counts change. Only versions
 * captured as a root, or as a root's own author, are complete; a quoted
 * entry's author is often just a name. The entity a collection is about is
 * never replaced, so its history still reads.
 */
function attachCurrentProfiles(r: Reader, views: readonly WithGraph[]): void {
  const authors = views.flatMap((view) => {
    if (!view.graph) return []
    const keys = graphAuthors(view.graph)
    return view.graph.entities.filter((e) => keys.has(e.key) && e.id)
  })
  const ids = [...new Set(authors.map((e) => e.id!))]
  if (!ids.length) return
  const rows = r.db.all<{
    entity: string
    version: string
    data: string
    metrics: string | null
    avatar: string | null
  }>(sql`
    SELECT wanted.value AS entity, ev.id AS version, ev.data, m.metrics,
      ${sql.raw(avatarOf('r', 're.entity_key'))} AS avatar
    FROM json_each(${list(ids)}) wanted
    -- The account's newest capture as a root or a root's author.
    JOIN catalog k ON k.id = (
      SELECT s.id FROM catalog s WHERE s.subject_entity_id = wanted.value
      ORDER BY s.revision_at DESC, s.revision_id DESC LIMIT 1)
    JOIN revisions r ON r.id = k.revision_id
    LEFT JOIN capture_metrics m ON m.capture_id = r.capture_id
    JOIN revision_entities re ON re.revision_id = r.id
    JOIN entity_versions ev ON ev.id = re.entity_version_id
      AND ev.entity_id = wanted.value`)
  const avatars = assetsById(
    r,
    rows.map((row) => row.avatar).filter((id): id is string => !!id),
  )
  const latest = new Map(rows.map((row) => [row.entity, row]))
  for (const entity of authors) {
    const row = latest.get(entity.id!)
    if (!row || row.version === entity.version_id) continue
    // The current version reads with the counts its capture saw.
    const metrics = row.metrics ? parseJson<Metrics>(row.metrics) : undefined
    const current: EntityVersionView = {
      id: row.version,
      data: overlayMetrics(
        parseJson<Record<string, unknown>>(row.data),
        metrics?.[metricKey(entity)],
      ),
    }
    const avatar = row.avatar && avatars.get(row.avatar)
    // An avatar saved here wins over one only the platform has, as from a
    // version made of a follow list.
    if (avatar && (avatar.state === 'ready' || !hasAvatar(entity)))
      current.assets = [avatar]
    entity.current = current
  }
}

/**
 * Saved revisions anywhere that repost or quote the collection's root,
 * one per source identity, read at the source's latest saved version. The
 * captured graph is never changed, and a source must stay saved to count.
 */
export function attachIncomingRelations(r: Reader, view: CollectionView): void {
  const graph = view.graph
  const root = graph?.entities.find((e) => e.key === graph.root)?.id
  if (!root) return
  const rows = r.db.all<{
    type: string
    id: string
    version: string
    kind: string
    external: string
    data: string
    author_id: string | null
    author_version: string | null
    author_type: string | null
    author_external: string | null
    author_data: string | null
  }>(sql`
    WITH incoming AS (
      SELECT DISTINCT sv.entity_id AS source, rel.kind AS type
      FROM entity_versions tv
      JOIN revision_entities tr ON tr.entity_version_id = tv.id
      JOIN entity_relations rel ON rel.revision_id = tr.revision_id
        AND rel.target_key = tr.entity_key
      JOIN revisions rv ON rv.id = rel.revision_id
      JOIN library l ON l.collection_id = rv.collection_id
      JOIN revision_entities sr ON sr.revision_id = rel.revision_id
        AND sr.entity_key = rel.source_key
      JOIN entity_versions sv ON sv.id = sr.entity_version_id
      WHERE tv.entity_id = ${root} AND rel.kind IN ('reposted', 'quoted')
    ), latest AS (
      SELECT * FROM (
        SELECT incoming.source, v.id AS version, v.data, ref.revision_id,
          ref.entity_key,
          row_number() OVER (PARTITION BY incoming.source
            ORDER BY rv.created_at DESC, v.created_at DESC, rv.id DESC) AS n
        FROM (SELECT DISTINCT source FROM incoming) incoming
        -- The few sources drive; otherwise SQLite may scan every reference.
        CROSS JOIN entity_versions v ON v.entity_id = incoming.source
        JOIN revision_entities ref ON ref.entity_version_id = v.id
        JOIN revisions rv ON rv.id = ref.revision_id
        JOIN library l ON l.collection_id = rv.collection_id
      ) WHERE n = 1
    )
    SELECT incoming.type, e.id, latest.version, e.kind, e.external_id AS external,
      latest.data, ${sql.raw(AUTHOR_COLUMNS)}
    FROM incoming
    JOIN latest ON latest.source = incoming.source
    JOIN entities e ON e.id = incoming.source
    ${sql.raw(authorJoins('latest.revision_id', 'latest.entity_key'))}
    ORDER BY incoming.type, e.platform, e.kind, e.external_id`)
  if (!rows.length) return
  // Read the sources like a graph quoting each of them, so they link,
  // summarize and show current authors the way a quoted post does.
  const sources: GraphView = { root: '', entities: [], relations: [] }
  const incoming: IncomingRelation[] = rows.map((row, i) => {
    const entity: EntityView = {
      id: row.id,
      version_id: row.version,
      key: `incoming_${i}`,
      type: row.kind,
      external_id: row.external,
      data: parseJson(row.data),
    }
    sources.entities.push(entity)
    sources.relations.push({ source: '', target: entity.key, type: 'quoted' })
    const relation: IncomingRelation = { type: row.type, entity }
    if (row.author_id) {
      relation.author = {
        id: row.author_id,
        version_id: row.author_version!,
        key: `${entity.key}_author`,
        type: row.author_type!,
        external_id: row.author_external!,
        data: parseJson(row.author_data),
      }
      sources.entities.push(relation.author)
      sources.relations.push({
        source: entity.key,
        target: relation.author.key,
        type: AUTHORED_BY,
      })
    }
    return relation
  })
  // What a quoting post quotes is this post itself: nothing nests.
  linkEntities(r, [{ graph: sources }], false)
  // A saved quoting post shows its own media the way a quoted one does.
  const saved = savedPosts(r, [
    ...new Set(
      incoming
        .map((i) => i.entity.saved_collection_id)
        .filter((id): id is string => !!id),
    ),
  ])
  for (const relation of incoming) {
    const post = saved.get(relation.entity.saved_collection_id ?? '')
    if (!post) continue
    // A reposting account's saved collection is a profile with no content
    // media; the avatar it lent is all the account has to show.
    const avatars =
      relation.entity.assets?.filter((a) => a.purpose === 'avatar') ?? []
    const assets = [...avatars, ...post.assets]
    if (assets.length) relation.entity.assets = assets
    else delete relation.entity.assets
    relation.author ??= post.author
    if (post.poll) relation.entity.saved_poll = post.poll
    if (post.mentions.length) relation.entity.saved_mentions = post.mentions
  }
  view.incoming_relations = incoming
}

/**
 * An entity at its newest version within saved content, as that revision
 * shows it, with the counts its capture saw.
 */
export function getEntity(r: Reader, id: string): EntityView {
  const row = r.db.get<{
    capture_id: string
    key: string
    version: string
    kind: string
    external_id: string
    data: string
    skeleton: string | null
  }>(sql`
    SELECT r.capture_id, re.entity_key AS key, ev.id AS version, e.kind,
      e.external_id, ev.data,
      -- Its media positions and context flag, from the graph's skeleton.
      (SELECT ge.value FROM json_each(r.payload, '$.graph.entities') ge
        WHERE ge.value ->> 'key' = re.entity_key) AS skeleton
    FROM entity_versions ev
    JOIN entities e ON e.id = ev.entity_id
    JOIN revision_entities re ON re.entity_version_id = ev.id
    JOIN revisions r ON r.id = re.revision_id
    JOIN library l ON l.collection_id = r.collection_id
    WHERE ev.entity_id = ${id}
    ORDER BY ev.created_at DESC, r.created_at DESC, r.id DESC
    LIMIT 1`)
  if (!row) throw new AppError('not_found')
  if (!row.skeleton) throw new Error('missing stored entity snapshot')
  const skeleton = parseJson<{
    resource_indices?: number[]
    context_only?: boolean
  }>(row.skeleton)
  const entity = entityView({
    id,
    version_id: row.version,
    key: row.key,
    type: row.kind,
    external_id: row.external_id,
    data: parseJson<Record<string, unknown>>(row.data),
    ...(skeleton.resource_indices
      ? { resource_indices: skeleton.resource_indices }
      : {}),
    ...(skeleton.context_only ? { context_only: true } : {}),
  })
  const media = (
    assetsByCapture(r, [row.capture_id]).get(row.capture_id) ?? []
  ).filter((asset) => entity.resource_indices?.includes(asset.position))
  if (media.length) entity.assets = media
  const graph: GraphView = {
    root: entity.key,
    entities: [entity],
    relations: [],
  }
  applyMetrics(graph, metricsOf(r, row.capture_id))
  return entity
}
