import { Buffer } from 'node:buffer'
import { and, eq } from 'drizzle-orm'
import {
  captures,
  captureTargets,
  collections,
  library,
  submissions,
} from '#db/schema.ts'
import { inJson } from '#db/sql.ts'
import { AppError, isAppError } from '#errors.ts'
import { markRepostedBy } from '#library/catalog.ts'
import { pastCutoff } from '#platforms/listing.ts'
import { provider as findProvider, supports } from '#platforms/registry.ts'
import { pace, type CaptureContext } from './context.ts'
import {
  budget,
  matchesFilters,
  storedOptions,
  withinDates,
} from './options.ts'
import { MAX_QUOTE_DEPTH, quotedPosts, quoteKey } from './quote-chain.ts'
import { unsaveIfEmpty } from './scope.ts'
import { dropStaging, loadStaging } from './staging.ts'
import {
  hydratesReferences,
  isSaved,
  markUnreferenced,
  submit,
  type Job as SubmitJob,
} from './submit.ts'
import type { Job } from '#jobs/queue.ts'

/** A related target as stored on its capture. */
export interface StoredTarget {
  url: string
  refreshAfterSeconds: number
  updatedAt: string
  publishedAt: string
  mediaTypes: string[]
  postType: string
  /** When it appeared on the timeline; absent when unknown. */
  listedAt?: string
  pinned?: boolean
}

const PAGE_TARGET = 100
/** Members submitted between pauses (`pace`), so others can write. */
const PACE_EVERY = 10
// Submissions being expanded here: a second job for one (the fallback and
// the one its capture queued at its end) leaves it to the first.
const expanding = new Set<string>()

/**
 * Submit what a capture page lists (members and references) and, while the
 * budget lasts, the next page. The budget and the date range only decide
 * whether to read on: what a page read lists is saved, also past them (the
 * content filters still leave posts out), since the next page starts after
 * it and nothing would read the rest again.
 * Each member is its own transaction, with a pause every few (`pace`).
 */
export async function runRelated(ctx: CaptureContext, job: Job): Promise<void> {
  if (expanding.has(job.ref)) return
  expanding.add(job.ref)
  try {
    await expand(ctx, job)
  } finally {
    expanding.delete(job.ref)
  }
}

async function expand(ctx: CaptureContext, job: Job): Promise<void> {
  const { db } = ctx
  const loaded = db
    .select({
      submission: submissions,
      capture: captures,
      url: collections.url,
    })
    .from(submissions)
    .innerJoin(captures, eq(captures.id, submissions.captureId))
    .innerJoin(collections, eq(collections.id, captures.collectionId))
    .where(eq(submissions.id, job.ref))
    .get()
  if (!loaded) throw new AppError('not_found')
  const { submission, capture } = loaded
  if (submission.relatedState !== 'pending' || submission.collectionStopped)
    return
  // Still running: when it ends it queues this again (`deliveries`). Waiting
  // here instead would claim and snooze every such job every few seconds,
  // and an update has thousands.
  if (capture.state === 'queued' || capture.state === 'downloading') return
  if (capture.state === 'failed') {
    failRelated(ctx, submission.id, '所在页面采集失败')
    return
  }
  const source = {
    providerId: submission.relatedProvider,
    connectionId: submission.relatedConnection ?? undefined,
  }

  // The capture may have moved to its canonical collection meanwhile.
  db.transaction((tx) => {
    const from = submission.relatedSourceCollection
    const current = capture.collectionId
    if ((!from || !isSaved(tx, from)) && !isSaved(tx, current))
      throw new AppError('not_found')
    if (!from || from === current) {
      return
    }

    // Who added it stays whose it was.
    const addedBy =
      tx
        .select({ addedBy: library.addedBy })
        .from(library)
        .where(eq(library.collectionId, from))
        .get()?.addedBy ?? submission.userId
    const inserted = tx
      .insert(library)
      .values({
        collectionId: current,
        providerId: submission.relatedProvider,
        connectionId: submission.relatedConnection,
        adapterId: submission.relatedAdapter,
        addedBy,
      })
      .onConflictDoNothing()
      .run()
    if (inserted.changes) markRepostedBy(tx, [current])
    unsaveIfEmpty(tx, from)
    markUnreferenced(tx, from, new Date(ctx.now?.() ?? Date.now()))
  })

  const submitChild = (
    input: Parameters<typeof submit>[1],
  ): SubmitJob | undefined => {
    try {
      return submit(ctx, {
        ...source,
        parentSubmission: submission.id,
        ...input,
      })
    } catch (error) {
      if (isAppError(error, 'collection_stopped')) return undefined
      throw error
    }
  }

  // An explicit request joined an automatic capture of a collection: run
  // the expanding capture it asked for instead.
  if (
    capture.automatic &&
    ctx.platforms.resolve(loaded.url).target.refreshOnSubmit
  ) {
    if (
      submitChild({
        url: loaded.url,
        options: storedOptions(submission.captureOptions),
        key: `related-expand:${submission.id}`,
      })
    )
      finish(ctx, submission.id, capture.id)
    return
  }

  const options = storedOptions(submission.captureOptions)
  // A profile captured without its posts submits nothing from its timeline.
  if (capture.isCollection && options.posts === 'none') {
    finish(ctx, submission.id, capture.id)
    return
  }
  const limit = submission.collectionLimit
  const targets =
    db
      .select({ targets: captureTargets.targets })
      .from(captureTargets)
      .where(eq(captureTargets.captureId, capture.id))
      .get()?.targets ?? []
  // The post this one quotes continues its chain of quotes, one level
  // down, while a card down there is shown.
  const level = submission.quoteLevel
  const quoted =
    !capture.isCollection &&
    options.captureReferences &&
    level < MAX_QUOTE_DEPTH &&
    capture.revisionId
      ? quotedPosts(db, capture.revisionId)
      : new Set<string>()
  const onChain = (url: string) => {
    if (!quoted.size) return false
    try {
      return quoted.has(quoteKey(ctx.platforms.resolve(url).target))
    } catch {
      return false
    }
  }
  // Down the chain, a post that would not hydrate its references follows
  // its quote alone, from what is saved when it is: nesting never fetches
  // a post again, nor its author or mentions.
  if (
    level > 0 &&
    submission.parentSubmission &&
    !hydratesReferences(db, submission.parentSubmission)
  ) {
    for (const [index, target] of targets.entries()) {
      if (!onChain(target.url)) continue
      const submitted = submitChild({
        url: target.url,
        automatic: true,
        refreshAfterSeconds: 0,
        quoteLevel: level + 1,
        key: `related:${submission.id}:${index}`,
      })
      if (!submitted) return
    }
    finish(ctx, submission.id, capture.id)
    return
  }
  const prefetches = loadStaging(db, capture.id)?.targetPrefetch ?? []
  let keepsListing: boolean | undefined
  // Timeline posts as listed, and those that passed the filters and dates.
  let listed = 0
  let kept = 0
  const memberSubmissions: string[] = []
  for (const [index, target] of targets.entries()) {
    if (index % PACE_EVERY === PACE_EVERY - 1) await pace(ctx)
    let member = true
    // Listed before the date range: the page brought it, so it is saved,
    // as listed and without its references, which would cost requests.
    let outside = false
    if (capture.isCollection || !options.captureReferences)
      member = !ctx.platforms.resolve(target.url).target.collection
    if (member) {
      if (capture.isCollection) {
        listed++
        if (!matchesFilters(options, target)) continue
        if (withinDates(options, target)) kept++
        // One the listing gave no copy of would be asked for on its own.
        else if (
          prefetches[index] ||
          (keepsListing ??= keepsListings(ctx, capture))
        )
          outside = true
        else continue
        // The author's own thread around a post is part of the post.
      } else if (!options.captureReferences && target.postType !== 'thread')
        continue
    }
    const submitted = submitChild({
      url: target.url,
      automatic: true,
      refreshAfterSeconds: target.refreshAfterSeconds,
      prefetch: prefetches[index]
        ? Buffer.from(prefetches[index], 'base64')
        : undefined,
      ...(onChain(target.url) ? { quoteLevel: level + 1 } : {}),
      ...(outside ? { references: false } : {}),
      key: `related:${submission.id}:${index}`,
    })
    if (!submitted) return
    // Only posts within the range end an `until_existing` run.
    if (member && !outside) memberSubmissions.push(submitted.submissionId)
  }

  const next = capture.nextPageCursor
  // `max` budgets the posts that pass the filters and the date range; the
  // other modes the posts listed.
  const counted = options.posts === 'max' ? kept : listed
  let more =
    capture.isCollection &&
    listed > 0 &&
    (limit === 0 ? options.posts === 'max' : limit > counted)
  let nextOptions = options
  let capped = false
  // The timeline is newest first: once it has moved past the date cutoff,
  // later pages hold only posts before the range. Whichever of this and
  // `until_existing`'s saved posts comes first ends the run, complete.
  const dated =
    capture.isCollection &&
    !!options.since &&
    pastCutoff(targets, options.since)
  if (capture.isCollection && (options.finalPage || dated)) more = false
  else if (capture.isCollection && options.posts === 'until_existing') {
    // A post saved before this page was listed: read one page more, then stop.
    if (savedBefore(ctx, memberSubmissions))
      nextOptions = { ...options, finalPage: true }
    else
      // The post cap ran out first; the page's next cursor continues it. A
      // page continued already has its next page.
      capped =
        !more &&
        !!next &&
        next !== capture.pageCursor &&
        !submission.nextSubmission
  }
  if (next && next !== capture.pageCursor && more) {
    const remaining = limit > counted ? limit - counted : 0
    const key = `batch:${submission.id}`
    const submitted = submitChild({
      url: loaded.url,
      pageCursor: next,
      pageSize: Math.min(remaining, PAGE_TARGET),
      collectionLimit: remaining,
      options: nextOptions,
      key,
    })
    if (!submitted) return
    const page = db
      .select({ id: submissions.id })
      .from(submissions)
      .where(eq(submissions.idemKey, key))
      .get()
    if (page)
      db.update(submissions)
        .set({ nextSubmission: page.id })
        .where(eq(submissions.id, submission.id))
        .run()
  }
  finish(ctx, submission.id, capture.id, capped)
}

/**
 * Read on where the post cap stopped a timeline (`until_existing`), with the
 * run's options and a fresh cap. The page joins the run's chain, so its
 * posts belong to the same record.
 */
export function continuePages(
  ctx: CaptureContext,
  last: {
    submission: typeof submissions.$inferSelect
    capture: typeof captures.$inferSelect
  },
): SubmitJob {
  const cursor = last.capture.nextPageCursor
  if (!last.submission.timelineCapped || !cursor)
    throw new AppError('unsupported')
  const { url } = ctx.db
    .select({ url: collections.url })
    .from(collections)
    .where(eq(collections.id, last.capture.collectionId))
    .get()!
  const options = storedOptions(last.submission.captureOptions)
  const page = submit(ctx, {
    url,
    providerId: last.submission.relatedProvider,
    connectionId: last.submission.relatedConnection ?? undefined,
    parentSubmission: last.submission.id,
    pageCursor: cursor,
    ...budget(ctx, options),
    options,
    // The key runRelated would have used, had the cap not stopped it.
    key: `batch:${last.submission.id}`,
  })
  ctx.db
    .update(submissions)
    .set({ nextSubmission: page.submissionId, timelineCapped: false })
    .where(eq(submissions.id, last.submission.id))
    .run()
  return page
}

/**
 * Whether the capture's adapter builds a listed post from what its listing
 * read without a prefetch: one without prefetches (Instagram) keeps the
 * listing in the process instead.
 */
function keepsListings(
  ctx: CaptureContext,
  capture: { adapterId: string; providerId: string },
): boolean {
  try {
    const platform = ctx.platforms.byId(capture.adapterId)
    return !supports(
      findProvider(platform, capture.providerId),
      'capture.prefetch',
    )
  } catch {
    return false
  }
}

/** Whether any of these member submissions found its post already saved. */
function savedBefore(ctx: CaptureContext, submissionIds: string[]): boolean {
  if (!submissionIds.length) return false
  return !!ctx.db
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        inJson(submissions.id, submissionIds),
        eq(submissions.libraryAdded, false),
      ),
    )
    .get()
}

function finish(
  ctx: CaptureContext,
  submissionId: string,
  captureId: string,
  capped = false,
) {
  ctx.db.transaction((tx) => {
    // The targets are submitted: their prefetches have served.
    dropStaging(tx, captureId)
    tx.update(submissions)
      .set({ relatedState: 'complete', timelineCapped: capped })
      .where(
        and(
          eq(submissions.id, submissionId),
          eq(submissions.relatedState, 'pending'),
          eq(submissions.collectionStopped, false),
        ),
      )
      .run()
  })
}

export function failRelated(
  ctx: CaptureContext,
  submissionId: string,
  message: string,
): void {
  ctx.db
    .update(submissions)
    .set({ relatedState: 'failed', relatedError: message })
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.relatedState, 'pending'),
      ),
    )
    .run()
}

/**
 * Stop a collection capture: no further members or pages are submitted.
 * Captures already queued still finish.
 */
export function stopCollection(
  ctx: CaptureContext,
  submissionId: string,
): void {
  ctx.db.transaction((tx) => {
    const root = tx
      .select({ isCollection: captures.isCollection })
      .from(submissions)
      .innerJoin(captures, eq(captures.id, submissions.captureId))
      .where(eq(submissions.id, submissionId))
      .get()
    if (!root) throw new AppError('not_found')
    if (!root.isCollection) throw new AppError('unsupported')
    const seen = new Set<string>()
    let frontier = [submissionId]
    while (frontier.length) {
      const ids = frontier.filter((id) => !seen.has(id))
      for (const id of ids) seen.add(id)
      if (!ids.length) break
      const rows = tx
        .select({ id: submissions.id, next: submissions.nextSubmission })
        .from(submissions)
        .where(inJson(submissions.id, ids))
        .all()
      const children = tx
        .select({ id: submissions.id })
        .from(submissions)
        .where(inJson(submissions.parentSubmission, ids))
        .all()
      const pages = tx
        .select({ id: submissions.id })
        .from(submissions)
        .where(
          inJson(
            submissions.idemKey,
            ids.map((id) => `batch:${id}`),
          ),
        )
        .all()
      frontier = [
        ...rows.flatMap((row) => (row.next ? [row.next] : [])),
        ...children.map((row) => row.id),
        ...pages.map((row) => row.id),
      ]
    }
    const all = [...seen]
    tx.update(submissions)
      .set({ collectionStopped: true })
      .where(inJson(submissions.id, all))
      .run()
    tx.update(submissions)
      .set({ relatedState: 'complete' })
      .where(
        and(
          inJson(submissions.id, all),
          eq(submissions.relatedState, 'pending'),
        ),
      )
      .run()
  })
}
