import { sql, type SQL } from 'drizzle-orm'
import { overlayMetrics } from '#capture/metrics.ts'
import {
  metricKey,
  type Metrics,
  type Payload,
  type PayloadEntity,
  type PayloadRelation,
} from '#capture/payload.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Executor } from '#db/client.ts'
import type { VideoVariant } from '#platforms/protocol.ts'
import type { PlatformFacts } from '#platforms/registry.ts'
import type { Principal } from '#users/principal.ts'
import type { ShownState } from './source-states.ts'

/** What reads need from the capture context. */
export type Reader = Pick<CaptureContext, 'db' | 'blobs'>

/**
 * All a `GET` route may read with: it runs on a read thread
 * (`#reads/thread.ts`), which has the database and media links, and of the
 * platforms only their plain facts; no platform calls, job queue or
 * credentials. Typing a read with this keeps it from reaching them.
 */
export interface ReadContext extends Reader {
  platforms: PlatformFacts
  /**
   * Whom the read is for, which decides what it may show (`sees`): a
   * route's comes from its request (`readCtx`), the worker's and the
   * public pages' are `SYSTEM`.
   */
  principal: Principal
}

/** A media item as the web shows it, with signed URLs to fetch it. */
export interface AssetView {
  id: string
  purpose?: string
  position: number
  state: string
  error?: string
  /**
   * For `state` `unavailable` (the platform lists the media but says it
   * cannot be had): the platform's reason, such as X's `Deleted`; '' when
   * it gave none.
   */
  unavailable_reason?: string
  alt_text?: string
  sensitive: boolean
  sha256?: string
  mime?: string
  size: number
  /** A small derived image exists. */
  thumbnail?: boolean
  /**
   * A pixel size in the media's proportions, for the aspect ratio only: the
   * thumbnail's, read from its file, or else the original's as the platform
   * described it.
   */
  width?: number
  height?: number
  /** The original, for ready media. */
  url?: string
  thumbnail_url?: string
  /** The original as an attachment named `file_name`. */
  download_url?: string
  /**
   * What a download of it is called: the file's own name on the platform
   * where it has one (a document, also while not stored here), or else
   * one made of its id and type once it is stored.
   */
  file_name?: string
  /**
   * `image`, `video` or `file` (a document that is neither, offered for
   * download as it is), kept when the media is removed.
   */
  kind: string
  /**
   * Removed (`state` is `removed`) and no longer marked so: the
   * next capture downloads it again. Marks are cleared so only by restores
   * before they downloaded the media themselves.
   */
  download_again?: true
  /**
   * Removed, and its original still stored (within the grace period after
   * the removal): a restore links it back without a download.
   */
  recoverable?: true
  /**
   * Restored and its original downloading again: `state` is
   * `pending` (or `removed` for the collection's other captures listing it)
   * and the removal's thumbnail stands in until it is in.
   */
  restoring?: true
  /** Removed, and the download a restore started failed for good: why. */
  restore_error?: string
  /**
   * Removed because a download left it out as larger than its capture's
   * file size limit, not by the owner: a restore downloads it.
   */
  oversize?: true
  /** The size in bytes of a file left out for its size, when known. */
  source_size?: number
  /**
   * The platform's own address of an avatar or banner that was never
   * downloaded (an account known only from a follow list, say), for the
   * web to show from the platform. Absent once the image is saved here,
   * and on platforms whose image addresses expire (see `REMOTE_IMAGES`).
   */
  remote_url?: string
  /**
   * Post media's addresses on the platform's CDN, which the web shows
   * where this server has no file (downloading, failed, removed), where
   * its file fails to load, and for a video's smaller renditions
   * (platform media in docs/architecture.md). Only for `PLATFORM_MEDIA`.
   */
  platform?: PlatformMedia
}

/** The platform's own addresses of a post's image or video. */
export interface PlatformMedia {
  /** The image, or the video's rendition a capture would download. */
  url: string
  /** A video's still, a small size. */
  poster?: string
  /**
   * A video's renditions, largest first. Absent while not known (media
   * saved before captures kept them, until the backfill reaches it): the
   * web then plays `url` alone, as for `[]`.
   */
  variants?: VideoVariant[]
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
}

/**
 * A platform's file name as a download may be called: no path, no control
 * characters, nothing a header would have to quote.
 */
function downloadName(name: string): string {
  let out = ''
  for (const char of name) {
    const code = char.codePointAt(0)!
    out +=
      code < 0x20 || code === 0x7f || String.raw`"\/`.includes(char)
        ? '_'
        : char
  }
  return out.trim().slice(0, 200)
}

export interface EntityVersionView {
  id: string
  data: Record<string, unknown>
  assets?: AssetView[]
}

export interface EntityView {
  id?: string
  version_id?: string
  key: string
  type: string
  external_id: string
  data: Record<string, unknown>
  resource_indices?: number[]
  context_only?: boolean
  assets?: AssetView[]
  /** The saved collection about this entity. */
  saved_collection_id?: string
  /** For a post kept by reference: what its saved collection says now. */
  saved_summary?: string
  saved_text?: string
  /**
   * The saved collection's language (`CollectionView.lang`): a post's
   * text's, an account's bio's, which also stands for its name.
   */
  saved_lang?: string
  saved_author?: EntityView
  /** For a post kept by reference whose saved version has a poll. */
  saved_poll?: SavedPoll
  /**
   * For a post kept by reference: the accounts its saved text mentions
   * (handle and name), linked like any graph entity, so its @handles
   * resolve as the post's own do.
   */
  saved_mentions?: EntityView[]
  /**
   * For a post: the accounts tagged in its photos that are saved here, by
   * the handle the tag gives (`data.username`), linked like any graph
   * entity with their current avatar (`library/photo-tags.ts`).
   */
  saved_photo_tags?: EntityView[]
  /**
   * For a saved post kept by reference: the post its saved collection
   * quotes (or, on Telegram, replies to) in turn, read the same way, down
   * to the deepest card the web nests (`library/entities.ts`).
   */
  saved_reference?: SavedReference
  /** An author's newest complete version, when it differs from this one. */
  current?: EntityVersionView
}

export interface SavedPoll {
  /** `poll`, `poll_votes_<n>`, `poll_voters` and `poll_final` only. */
  data: Record<string, unknown>
  /** When the counts were read, as the saved collection's `observed_at`. */
  observed_at: string
}

export interface SavedReference {
  type: 'quoted' | 'replied'
  entity: EntityView
}

export interface GraphView {
  root: string
  entities: EntityView[]
  relations: PayloadRelation[]
}

export interface IncomingRelation {
  type: string
  entity: EntityView
  author?: EntityView
}

export interface CollectionView {
  id: string
  url: string
  external_id: string
  provider_id: string
  revision_id: string
  text: string
  text_kind: string
  text_source?: string
  adapter_version: string
  author_name?: string
  published_at?: string
  summary?: string
  warnings: string[]
  assets: AssetView[]
  graph?: GraphView
  observed_at: string
  created_at: string
  /**
   * What the platform says, as `library/source-states.ts` works it out: a
   * post deleted (`deleted`), the account or a post's author suspended
   * (`suspended`), the account gone (a profile's `deleted`, a post's
   * `author_deleted`).
   */
  source_state?: ShownState
  source_state_at?: string
  saved_at?: string
  /**
   * The language of the text (an account's bio), a BCP 47 tag as
   * `catalog.lang` stores it (`ja`, `zh-Hans`); absent when unknown. An
   * older revision (a history point) has its newest revision's.
   */
  lang?: string
  storage_bytes?: number
  relation_types?: string[]
  incoming_relations?: IncomingRelation[]
  /**
   * A profile's account on another platform that the platforms say is the
   * same person's (Threads and Instagram, `linked-accounts.ts`).
   */
  linked_account?: EntityView
}

export interface Page<T> {
  items: T[]
  next_cursor?: string
  total_storage_bytes?: number
}

/** The newest revision of the collection named by `column`. */
export const head = (column: string) =>
  `(SELECT h.id FROM revisions h WHERE h.collection_id = ${column} ORDER BY h.created_at DESC, h.id DESC LIMIT 1)`

/** A JSON array parameter, to be read with json_each. */
export const list = (values: readonly unknown[]): SQL =>
  sql.join([sql.param(JSON.stringify(values))])

export const iso = (ms: number | Date): string => new Date(ms).toISOString()

export function parseJson<T>(raw: unknown): T {
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as T
}

interface AssetRow {
  capture_id: string
  id: string
  purpose: string
  position: number
  alt_text: string
  sensitive: number
  state: string
  error: string
  hash: string | null
  mime: string | null
  size: number | null
  /** The blob's upload to the remote store is confirmed. */
  remote: number | null
  thumb_key: string | null
  thumb_mime: string | null
  /** The thumbnail's upload to the remote store is confirmed. */
  thumb_remote: number
  restore: 'downloading' | 'failed' | null
  restore_error: string | null
  /** Why its mark says it is not stored (`removed_media.reason`). */
  reason: 'size' | null
  /** The size its server stated when it was left out for it. */
  source_size: number | null
  recoverable: number
  thumb_width: number | null
  thumb_height: number | null
  width: number | null
  height: number | null
  marked: number
  kind: string
  source_url: string
  /** The file's own name on the platform (`assets.file_name`). */
  file_name: string | null
  /** The platform's smaller rendition (`assets.thumbnail_url`). */
  platform_thumb: string | null
  /** JSON, or NULL while not known. */
  variants: string | null
  platform: string
}

function assetRows(r: Reader, where: SQL): AssetRow[] {
  return r.db.all<AssetRow>(sql`
    SELECT a.capture_id, a.id, a.purpose, a.position, a.alt_text, a.sensitive,
      a.state, a.error, a.kind, a.source_url, a.file_name,
      a.thumbnail_url AS platform_thumb, a.variants, b.hash, b.mime, b.size,
      b.remote_at IS NOT NULL AS remote,
      coalesce(t.key, rm.thumbnail_key) AS thumb_key,
      coalesce(t.mime, rm.thumbnail_mime) AS thumb_mime,
      coalesce(t.remote_at, rm.thumbnail_remote_at) IS NOT NULL
        AS thumb_remote,
      coalesce(t.width, rm.thumbnail_width) AS thumb_width,
      coalesce(t.height, rm.thumbnail_height) AS thumb_height,
      a.width, a.height,
      rm.media_key IS NOT NULL AS marked, rm.restore, rm.restore_error,
      rm.reason, rm.size AS source_size,
      a.state = 'removed' AND rm.blob_hash IS NOT NULL AND (
        EXISTS (SELECT 1 FROM blobs ob WHERE ob.hash = rm.blob_hash)
        OR EXISTS (SELECT 1 FROM media_garbage g
          WHERE g.key = rm.blob_hash AND g.claimed_at IS NULL)
      ) AS recoverable,
      co.platform
    FROM assets a
    JOIN captures ca ON ca.id = a.capture_id
    JOIN collections co ON co.id = ca.collection_id
    LEFT JOIN blobs b ON b.id = a.blob_id
    LEFT JOIN blob_thumbnails t ON t.blob_id = a.blob_id AND t.state = 'ready'
    -- Removed media, and media a restore downloads again, is shown by the
    -- thumbnail its mark kept.
    LEFT JOIN removed_media rm
      ON rm.media_key = a.media_key AND (a.state = 'removed'
        OR (a.state = 'pending' AND rm.restore = 'downloading'))
    WHERE ${where}
    ORDER BY a.capture_id, a.position`)
}

/** Images that stand for an account, which may be shown from the platform. */
const ACCOUNT_IMAGES = new Set(['avatar', 'banner'])

/**
 * Platforms whose image addresses keep working, so an account image not
 * saved here can be shown from them. Instagram's expire: there an
 * undownloaded avatar falls back to the initial instead of a broken image.
 * Mutable only so tests can let the fake platform stand in for X.
 */
export const REMOTE_IMAGES = new Set(['x'])

/** The platform's address of an account image not saved here, if any. */
function remoteURL(row: AssetRow): string | undefined {
  if (
    row.kind !== 'image' ||
    !ACCOUNT_IMAGES.has(row.purpose) ||
    !REMOTE_IMAGES.has(row.platform)
  )
    return
  try {
    const url = new URL(row.source_url)
    return url.protocol === 'https:' ? url.href : undefined
  } catch {
    return
  }
}

/**
 * Platforms whose post media the web shows from their CDN, by the hosts it
 * may come from, as the web app's CSP allows them (img-src and media-src
 * in `scripts/prepare-web-assets.ts`). X's addresses keep working and need
 * no cookie; a video needs no referrer, which the web never sends.
 * Instagram's expire. Mutable only so tests can let the fake platform in.
 */
export const PLATFORM_MEDIA: Record<
  string,
  { image: readonly string[]; video: readonly string[] }
> = {
  x: { image: ['pbs.twimg.com'], video: ['video.twimg.com'] },
}

function onHost(value: string | null, hosts: readonly string[] | undefined) {
  if (!value || !hosts) return
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && hosts.includes(url.hostname)
      ? url.href
      : undefined
  } catch {
    return
  }
}

function platformMedia(row: AssetRow): PlatformMedia | undefined {
  const hosts = PLATFORM_MEDIA[row.platform]
  // Every state: the web shows the platform's where there is no file
  // here (downloading, failed, removed) or this one fails to load.
  if (!hosts || row.purpose) return
  if (row.kind === 'image') {
    const url = onHost(row.source_url, hosts.image)
    return url ? { url } : undefined
  }
  if (row.kind !== 'video') return
  const url = onHost(row.source_url, hosts.video)
  if (!url) return
  const poster = onHost(row.platform_thumb, hosts.image)
  const variants =
    row.variants === null
      ? undefined
      : (parseJson<VideoVariant[]>(row.variants) ?? []).filter(
          (v) => !!onHost(v.url, hosts.video),
        )
  return {
    url,
    ...(poster ? { poster } : {}),
    ...(variants ? { variants } : {}),
  }
}

function assetView(r: Reader, row: AssetRow): AssetView {
  const ready = row.state === 'ready' && !!row.hash
  const removed = row.state === 'removed'
  // No file anywhere: X's CDN answers 404 for it too.
  const unavailable = row.state === 'unavailable'
  const restoring = row.restore === 'downloading'
  const remote = ready || removed || unavailable ? undefined : remoteURL(row)
  const platform = unavailable ? undefined : platformMedia(row)
  const thumbnail = !!row.thumb_key && !!row.thumb_mime
  const named = row.file_name ? downloadName(row.file_name) : ''
  const fileName = named || `${row.id}.${EXTENSIONS[row.mime ?? ''] ?? 'bin'}`
  return {
    id: row.id,
    ...(row.purpose ? { purpose: row.purpose } : {}),
    position: row.position,
    state: row.state,
    kind: row.kind,
    ...(removed && !row.marked ? { download_again: true as const } : {}),
    ...(removed && row.recoverable && !restoring
      ? { recoverable: true as const }
      : {}),
    ...(restoring ? { restoring: true as const } : {}),
    ...(removed && row.restore === 'failed'
      ? { restore_error: row.restore_error || '下载失败' }
      : {}),
    ...(row.reason === 'size'
      ? {
          oversize: true as const,
          ...(row.source_size ? { source_size: row.source_size } : {}),
        }
      : {}),
    ...(unavailable
      ? { unavailable_reason: row.error }
      : row.error
        ? { error: row.error }
        : {}),
    ...(row.alt_text ? { alt_text: row.alt_text } : {}),
    sensitive: !!row.sensitive,
    ...(row.hash ? { sha256: row.hash } : {}),
    ...(row.mime ? { mime: row.mime } : {}),
    size: row.size ?? 0,
    ...(thumbnail ? { thumbnail: true } : {}),
    ...(thumbnail && row.thumb_width && row.thumb_height
      ? { width: row.thumb_width, height: row.thumb_height }
      : row.width && row.height
        ? { width: row.width, height: row.height }
        : {}),
    ...(ready
      ? {
          url: r.blobs.url(row.hash!, {
            contentType: row.mime!,
            remote: !!row.remote,
          }),
          download_url: r.blobs.url(row.hash!, {
            contentType: row.mime!,
            filename: fileName,
          }),
          file_name: fileName,
        }
      : named
        ? { file_name: named }
        : {}),
    ...((ready || removed || restoring) && thumbnail
      ? {
          thumbnail_url: r.blobs.url(row.thumb_key!, {
            contentType: row.thumb_mime!,
            remote: !!row.thumb_remote,
          }),
        }
      : {}),
    ...(remote ? { remote_url: remote } : {}),
    ...(platform ? { platform } : {}),
  }
}

/** Every asset of each capture, in position order. */
export function assetsByCapture(
  r: Reader,
  captureIds: readonly string[],
): Map<string, AssetView[]> {
  const out = new Map<string, AssetView[]>(captureIds.map((id) => [id, []]))
  if (!captureIds.length) return out
  for (const row of assetRows(
    r,
    sql`a.capture_id IN (SELECT value FROM json_each(${list(captureIds)}))`,
  ))
    out.get(row.capture_id)?.push(assetView(r, row))
  return out
}

export function assetsById(
  r: Reader,
  ids: readonly string[],
): Map<string, AssetView> {
  if (!ids.length) return new Map()
  return new Map(
    assetRows(r, sql`a.id IN (SELECT value FROM json_each(${list(ids)}))`).map(
      (row) => [row.id, assetView(r, row)],
    ),
  )
}

/**
 * The avatar among the resources of entity `keyColumn` in revision
 * `revision`, as an SQL expression yielding the asset id: the first ready
 * one, or else one only the platform has (see `remote_url`).
 */
export const avatarOf = (revision: string, keyColumn: string) => `(
  SELECT av.id FROM json_each(${revision}.payload, '$.graph.entities') ge
  JOIN json_each(ge.value, '$.resource_indices') gi
  JOIN assets av ON av.capture_id = ${revision}.capture_id
    AND av.position = gi.value AND av.purpose = 'avatar'
    AND (av.state = 'ready' OR (av.kind = 'image' AND av.source_url LIKE 'https://%'
      AND (SELECT co.platform FROM captures ca
        JOIN collections co ON co.id = ca.collection_id
        WHERE ca.id = av.capture_id) IN (${[...REMOTE_IMAGES].map((p) => `'${p}'`).join(', ')})))
  WHERE ge.value ->> 'key' = ${keyColumn}
  ORDER BY av.state = 'ready' DESC, av.position LIMIT 1)`

export function entityView(entity: PayloadEntity): EntityView {
  return {
    ...(entity.id ? { id: entity.id } : {}),
    ...(entity.version_id ? { version_id: entity.version_id } : {}),
    key: entity.key,
    type: entity.type,
    external_id: entity.external_id,
    data: entity.data,
    ...(entity.resource_indices?.length
      ? { resource_indices: entity.resource_indices }
      : {}),
    ...(entity.context_only ? { context_only: true } : {}),
  }
}

/**
 * Revision content as a collection: content media on the collection, and
 * each entity's media (avatars included) on the entity.
 */
export function hydrate(
  payload: Payload,
  all: AssetView[],
): Pick<
  CollectionView,
  | 'author_name'
  | 'published_at'
  | 'summary'
  | 'text'
  | 'text_kind'
  | 'text_source'
  | 'adapter_version'
  | 'warnings'
  | 'assets'
  | 'graph'
> {
  const graph: GraphView | undefined = payload.graph && {
    root: payload.graph.root,
    entities: payload.graph.entities.map((e) => entityView(e)),
    relations: payload.graph.relations,
  }
  for (const asset of all)
    for (const entity of graph?.entities ?? [])
      for (const position of entity.resource_indices ?? [])
        if (position === asset.position) (entity.assets ??= []).push(asset)
  return {
    ...(payload.author_name ? { author_name: payload.author_name } : {}),
    ...(payload.published_at ? { published_at: payload.published_at } : {}),
    ...(payload.summary ? { summary: payload.summary } : {}),
    text: payload.text,
    text_kind: payload.text_kind,
    ...(payload.text_source ? { text_source: payload.text_source } : {}),
    adapter_version: payload.adapter_version,
    warnings: payload.warnings ?? [],
    assets: all.filter((a) => !a.purpose),
    ...(graph ? { graph } : {}),
  }
}

/** Put a capture's observed counts back into the graph. */
export function applyMetrics(
  graph: GraphView | undefined,
  metrics: Metrics | null | undefined,
): void {
  if (!graph || !metrics) return
  for (const entity of graph.entities)
    entity.data = overlayMetrics(entity.data, metrics[metricKey(entity)])
}

/** The counts a capture observed, if any. */
export function metricsOf(
  r: { db: Executor },
  captureId: string,
): Metrics | undefined {
  const row = r.db.get<{ metrics: string }>(
    sql`SELECT metrics FROM capture_metrics WHERE capture_id = ${captureId}`,
  )
  return row ? parseJson<Metrics>(row.metrics) : undefined
}
