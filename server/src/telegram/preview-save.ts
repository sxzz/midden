// What a preview's 「收藏」 saves, and which capture a press is.
import { eq } from 'drizzle-orm'
import { loadPreview } from '#capture/preview.ts'
import {
  captures,
  collections,
  identityRequests,
  submissions,
} from '#db/schema.ts'
import type { Executor } from '#db/client.ts'

/**
 * A link shown as a preview: fetched (`link_previews`), or in the library
 * already and shown from there, its button naming the collection then.
 */
export interface SaveSource {
  id: string
  url: string
  /** What to capture: the link as it was asked, where it is known. */
  input: string
}

export function saveSource(db: Executor, id: string): SaveSource | undefined {
  const preview = loadPreview(db, id)
  if (preview) return { id, url: preview.url, input: preview.input }
  const saved = db
    .select({ url: collections.url })
    .from(collections)
    .where(eq(collections.id, id))
    .get()
  return saved && { id, url: saved.url, input: saved.url }
}

/**
 * The idempotency key of a press: one capture per source and person, so
 * pressing again while it runs, or once saved, starts nothing new; after a
 * failure, the button given back tries again (`<key>:<n>`).
 */
export function saveKey(db: Executor, id: string, userId: string): string {
  const base = `preview:${id}:${userId}`
  for (let n = 0; ; n++) {
    const key = n ? `${base}:${n}` : base
    if (keyState(db, key) !== 'failed') return key
  }
}

/** The source a press's key names. */
export const keySource = (key: string) => key.split(':', 3)[1] ?? ''

function keyState(db: Executor, key: string): string | undefined {
  const submitted = db
    .select({ state: captures.state })
    .from(submissions)
    .innerJoin(captures, eq(captures.id, submissions.captureId))
    .where(eq(submissions.idemKey, key))
    .get()
  if (submitted) return submitted.state
  // A profile named by its handle, until identified.
  return db
    .select({ state: identityRequests.state })
    .from(identityRequests)
    .where(eq(identityRequests.idemKey, key))
    .get()?.state
}
