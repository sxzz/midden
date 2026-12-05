import * as v from 'valibot'
import { AppError } from '#errors.ts'
import type { CaptureContext } from './context.ts'

/**
 * How much of a profile's timeline a capture reads:
 * - `none`: the profile alone;
 * - `latest`: its newest `count` posts as listed;
 * - `until_existing`: pages until one lists a post saved before, then one
 *   page more, at most `TIMELINE_CAP` posts (continuable);
 * - `max`: until `count` posts are kept within the date range, or all of
 *   them.
 *
 * These and the date range only decide whether to read another page: every
 * post a page read lists is saved (`runRelated`).
 */
export const postModes = ['none', 'latest', 'until_existing', 'max'] as const
export type PostMode = (typeof postModes)[number]

/** Relative post date ranges, in days. */
export const sinceDays = [1, 7, 30, 90, 365] as const

export const MAX_POSTS = 100_000
export const DEFAULT_LATEST = 100
/**
 * The largest file a capture downloads by default, in MiB: 0, no limit.
 * A capture keeps every file unless its options say otherwise, so captures
 * and watches made before the option behave as they did.
 */
export const DEFAULT_MAX_FILE_MB = 0
/** The most `maxFileMb` may name: no platform here has larger files. */
export const MAX_FILE_MB = 16_384
/**
 * Timeline posts `until_existing` reads per profile, per run or per
 * continuation of one: a profile never captured has no saved posts to stop at.
 */
export const TIMELINE_CAP = 1000

/**
 * What a capture or an update does, the same for both. Profiles use all of
 * it; a single post only `captureReferences`.
 */
export interface CaptureOptions {
  posts: PostMode
  /** `latest`: how many; `max`: at most how many, none for all. */
  count?: number
  /**
   * Read on only while the timeline is within the last this many days.
   * Older posts on a page read are saved too, without their references.
   */
  sinceDays?: (typeof sinceDays)[number]
  /**
   * Capture the posts quotes and reposts refer to. Without them a pure
   * repost, which is the original itself, is left out too.
   */
  captureReferences: boolean
  /** Also fetch the following and followers lists. */
  relations: boolean
  /**
   * The largest media file to download, in MiB; 0 for no limit. A larger
   * one keeps its thumbnail and what is known of the file, to be
   * downloaded by hand (`size-limit.ts`). Options stored before it
   * existed have none, which reads as the default.
   */
  maxFileMb?: number
}

/** As stored on each submission: resolved once, inherited by its pages. */
export interface StoredOptions extends CaptureOptions {
  /** The cutoff `sinceDays` named when the run started. */
  since?: string
  /** `until_existing` found saved posts: this page is its last. */
  finalPage?: boolean
}

export const DEFAULT_OPTIONS: CaptureOptions = Object.freeze({
  posts: 'latest',
  count: DEFAULT_LATEST,
  captureReferences: true,
  relations: false,
  maxFileMb: DEFAULT_MAX_FILE_MB,
})

/** The request body both `/captures` and `/updates` take; all optional. */
export const OptionsBody = v.pipe(
  v.strictObject({
    posts: v.optional(v.picklist(postModes)),
    count: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_POSTS)),
    ),
    since_days: v.optional(v.picklist(sinceDays)),
    capture_references: v.optional(v.boolean()),
    relations: v.optional(v.boolean()),
    max_file_mb: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(MAX_FILE_MB)),
    ),
    // Dropped, since every post a page lists is kept: still accepted from
    // older callers, and ignored.
    media_only: v.optional(v.boolean()),
    include_shared: v.optional(v.boolean()),
  }),
  v.transform(({ media_only: _, include_shared: __, ...options }) => options),
)
// eslint-disable-next-line @typescript-eslint/no-redeclare -- schema and type share the name
export type OptionsBody = v.InferOutput<typeof OptionsBody>

/** A request's options with the defaults filled in. */
export function resolveOptions(body: OptionsBody = {}): CaptureOptions {
  const posts = body.posts ?? DEFAULT_OPTIONS.posts
  if (body.count !== undefined && posts !== 'latest' && posts !== 'max')
    throw new AppError('invalid_request', '只有最新和最多可以设置条数')
  return normalize({
    posts,
    count: body.count,
    sinceDays: body.since_days,
    captureReferences:
      body.capture_references ?? DEFAULT_OPTIONS.captureReferences,
    relations: body.relations ?? DEFAULT_OPTIONS.relations,
    maxFileMb: body.max_file_mb,
  })
}

/** One spelling for each choice, so equal options compare equal. */
function normalize(options: CaptureOptions): CaptureOptions {
  const { count, sinceDays, maxFileMb, ...rest } = withoutDropped(options)
  return {
    ...rest,
    ...(rest.posts === 'latest' ? { count: count ?? DEFAULT_LATEST } : {}),
    ...(rest.posts === 'max' && count !== undefined ? { count } : {}),
    ...(sinceDays === undefined ? {} : { sinceDays }),
    maxFileMb: maxFileMb ?? DEFAULT_MAX_FILE_MB,
  }
}

/** The options' file size limit in bytes; 0 for none. */
export function maxFileBytes(options: CaptureOptions): number {
  return (options.maxFileMb ?? DEFAULT_MAX_FILE_MB) * 1024 * 1024
}

export function checkOptions(options: CaptureOptions): void {
  if (
    !postModes.includes(options.posts) ||
    (options.count !== undefined &&
      (!Number.isSafeInteger(options.count) ||
        options.count < 1 ||
        options.count > MAX_POSTS)) ||
    (options.sinceDays !== undefined &&
      !sinceDays.includes(options.sinceDays)) ||
    (options.maxFileMb !== undefined &&
      (!Number.isSafeInteger(options.maxFileMb) ||
        options.maxFileMb < 0 ||
        options.maxFileMb > MAX_FILE_MB))
  )
    throw new AppError('invalid_target')
}

/** The options a run was asked for, without what it resolved on the way. */
export function publicOptions(stored: StoredOptions): CaptureOptions {
  const { since: _, finalPage: __, ...options } = stored
  return normalize(options)
}

/** A submission's stored options; none stored means the defaults. */
export function storedOptions(value: unknown): StoredOptions {
  return value ? withoutDropped(value as StoredOptions) : DEFAULT_OPTIONS
}

/**
 * Options stored before `mediaOnly` and `includeShared` were dropped (every
 * post a page lists is kept) still name them; they mean nothing now.
 */
function withoutDropped<T extends CaptureOptions>(options: T): T {
  if (!('mediaOnly' in options) && !('includeShared' in options)) return options
  const {
    mediaOnly: _,
    includeShared: __,
    ...rest
  } = options as T & { mediaOnly?: boolean; includeShared?: boolean }
  return rest as T
}

/** Fix the date cutoff of a run that starts now; its pages keep it. */
export function startOptions(
  options: StoredOptions,
  now: number,
): StoredOptions {
  if (options.sinceDays === undefined || options.since) return options
  return {
    ...options,
    since: new Date(now - options.sinceDays * 86_400_000).toISOString(),
  }
}

export const timelineCap = (ctx: CaptureContext) =>
  ctx.timelineCap ?? TIMELINE_CAP

/**
 * The first page's size and the run's post budget; a budget of 0 is
 * unlimited for `max` and reads nothing more otherwise.
 */
export function budget(
  ctx: CaptureContext,
  options: CaptureOptions,
): { collectionLimit: number; pageSize: number } {
  let limit = 0
  if (options.posts === 'latest' || options.posts === 'max')
    limit = options.count ?? 0
  else if (options.posts === 'until_existing') limit = timelineCap(ctx)
  return { collectionLimit: limit, pageSize: Math.min(limit, 100) }
}

/** The JSON a record shows of the options it ran with. */
export function optionsJson(options: CaptureOptions): OptionsBody {
  return {
    posts: options.posts,
    ...(options.count === undefined ? {} : { count: options.count }),
    ...(options.sinceDays === undefined
      ? {}
      : { since_days: options.sinceDays }),
    capture_references: options.captureReferences,
    relations: options.relations,
    max_file_mb: options.maxFileMb ?? DEFAULT_MAX_FILE_MB,
  }
}

export interface ListedTarget {
  publishedAt: string
  postType: string
}

/**
 * Whether a listed timeline post is kept: everything a page lists is, but
 * a pure repost without the posts reposts refer to, as it is the original
 * itself.
 */
export function keepsListed(
  options: StoredOptions,
  target: ListedTarget,
): boolean {
  return options.captureReferences || target.postType !== 'repost'
}

/**
 * Whether a listed timeline post was published within the run's date range.
 * The range bounds what a run asks for, not what it keeps: a post a page
 * read lists from before it is still saved (`runRelated`).
 */
export function withinDates(
  options: StoredOptions,
  target: ListedTarget,
): boolean {
  if (!options.since) return true
  const published = Date.parse(target.publishedAt)
  return !Number.isNaN(published) && published >= Date.parse(options.since)
}
