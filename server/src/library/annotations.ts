import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import { collectionTags, folders, library, notes, tags } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { sees, type Seeing } from '#users/principal.ts'
import { tagIdsOf } from './folder-query.ts'
import type { Database, Executor, Transaction } from '#db/client.ts'

export interface Tag {
  id: string
  name: string
}

export interface Annotation {
  note: string
  tags: Tag[]
}

export interface AnnotationUpdate {
  note?: string
  tagIds?: string[]
  tagNames?: string[]
}

const MAX_NOTE = 10_000
const MAX_TAGS = 100
const MAX_TAG_NAME = 64
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

const runes = (value: string) => [...value].length

/** A tag name as stored: trimmed, not empty, at most 64 characters. */
export function checkTagName(
  raw: string,
  kind: 'invalid_annotation' | 'invalid_tag',
): string {
  const name = raw.trim()
  if (!name || runes(name) > MAX_TAG_NAME || name.includes('\0'))
    throw new AppError(kind)
  return name
}

/** The tags whoever asks has, their own: a share's visitor has none. */
export function listTags(r: Seeing): Tag[] {
  if (!sees(r.principal).tags) return []
  return r.db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.userId, r.principal.userId))
    .orderBy(asc(tags.name), asc(tags.id))
    .all()
}

/** A tag of this user's by id or exact name. */
export function ownTag(
  db: Executor,
  userId: string,
  ref: string,
): Tag | undefined {
  return db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(
      and(
        eq(tags.userId, userId),
        UUID.test(ref) ? eq(tags.id, ref.toLowerCase()) : eq(tags.name, ref),
      ),
    )
    .get()
}

/**
 * Tags nothing uses any more go away. A folder filtering on a tag, wanted
 * or excluded, keeps it,
 * so a tag used for grouping survives while its folder is empty.
 */
export function pruneTags(tx: Transaction): void {
  const kept = tx
    .select({ query: folders.query })
    .from(folders)
    .all()
    .flatMap((folder) => tagIdsOf(folder.query))
  tx.delete(tags)
    .where(
      and(
        sql`NOT EXISTS (SELECT 1 FROM ${collectionTags} WHERE ${collectionTags.tagId} = ${tags.id})`,
        notInArray(tags.id, kept),
      ),
    )
    .run()
}

/** What a wanted tag that is not the user's becomes: a tag on nothing. */
const NO_TAG = '00000000-0000-0000-0000-000000000000'

/**
 * A list filter's tags (ids, as `tag` and `not_tag` give them) read as this
 * user's: anyone else's answers as a tag that does not exist, so a wanted
 * one selects nothing and an excluded one excludes nothing.
 */
export function ownTagFilter<
  F extends { tag?: string | undefined; notTag?: string | undefined },
>(db: Executor, userId: string, filter: F): F {
  if (!filter.tag && !filter.notTag) return filter
  const split = (ids?: string) => (ids ? ids.split(',').filter(Boolean) : [])
  const given = [...split(filter.tag), ...split(filter.notTag)]
  const own = new Set(
    given.some((id) => UUID.test(id))
      ? db
          .select({ id: tags.id })
          .from(tags)
          .where(
            and(
              eq(tags.userId, userId),
              inArray(
                tags.id,
                given.filter((id) => UUID.test(id)),
              ),
            ),
          )
          .all()
          .map((row) => row.id)
      : [],
  )
  const wanted = [
    ...new Set(split(filter.tag).map((id) => (own.has(id) ? id : NO_TAG))),
  ]
  const excluded = split(filter.notTag).filter((id) => own.has(id))
  return {
    ...filter,
    tag: wanted.length ? wanted.join(',') : undefined,
    notTag: excluded.length ? excluded.join(',') : undefined,
  }
}

/** A user's own note and tags on a collection of the pool. */
export function readAnnotation(
  db: Executor,
  userId: string,
  collectionId: string,
): Annotation {
  const saved = db
    .select({ note: notes.note })
    .from(library)
    .leftJoin(
      notes,
      and(
        eq(notes.collectionId, library.collectionId),
        eq(notes.userId, userId),
      ),
    )
    .where(eq(library.collectionId, collectionId))
    .get()
  if (!saved) throw new AppError('not_found')
  return {
    note: saved.note ?? '',
    tags: db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .innerJoin(collectionTags, eq(collectionTags.tagId, tags.id))
      .where(
        and(
          eq(collectionTags.collectionId, collectionId),
          eq(tags.userId, userId),
        ),
      )
      .orderBy(asc(tags.name), asc(tags.id))
      .all(),
  }
}

/** Set a user's note on a collection; an empty one is no row. */
function writeNote(
  tx: Executor,
  userId: string,
  collectionId: string,
  note: string,
): void {
  if (!note) {
    tx.delete(notes)
      .where(
        and(eq(notes.userId, userId), eq(notes.collectionId, collectionId)),
      )
      .run()
    return
  }
  tx.insert(notes)
    .values({ userId, collectionId, note })
    .onConflictDoUpdate({
      target: [notes.userId, notes.collectionId],
      set: { note },
      // Unchanged, no write: the triggers would count a change.
      setWhere: sql`${notes.note} IS NOT ${note}`,
    })
    .run()
}

function validate(update: AnnotationUpdate): void {
  const invalid = () => new AppError('invalid_annotation')
  if (
    update.note !== undefined &&
    (runes(update.note) > MAX_NOTE || update.note.includes('\0'))
  )
    throw invalid()
  if (update.tagNames !== undefined) {
    if (update.tagIds !== undefined || update.tagNames.length > MAX_TAGS)
      throw invalid()
    for (const name of update.tagNames) checkTagName(name, 'invalid_annotation')
  }
  if (
    update.tagIds !== undefined &&
    (update.tagIds.length > MAX_TAGS ||
      update.tagIds.some((id) => !UUID.test(id)))
  )
    throw invalid()
}

/**
 * Change a user's note on a collection of the pool and/or replace their tags
 * on it, atomically. Others' notes and tags on it stay.
 */
export function updateAnnotation(
  db: Database,
  userId: string,
  collectionId: string,
  update: AnnotationUpdate,
): Annotation {
  validate(update)
  return db.transaction((tx) => {
    readAnnotation(tx, userId, collectionId)
    if (update.note !== undefined)
      writeNote(tx, userId, collectionId, update.note)
    let ids = update.tagIds
    if (update.tagNames !== undefined)
      ids = [...new Set(update.tagNames.map((n) => n.trim()))].map(
        (name) => ensureTag(tx, userId, name).id,
      )
    if (ids !== undefined) {
      const unique = [...new Set(ids)]
      const found = unique.length
        ? tx
            .select({ id: tags.id })
            .from(tags)
            .where(and(inArray(tags.id, unique), eq(tags.userId, userId)))
            .all()
        : []
      if (found.length !== unique.length) throw new AppError('not_found')
      tx.delete(collectionTags)
        .where(
          and(
            eq(collectionTags.collectionId, collectionId),
            inArray(collectionTags.tagId, ownTagIds(userId)),
          ),
        )
        .run()
      for (const tagId of unique)
        tx.insert(collectionTags).values({ collectionId, tagId }).run()
      pruneTags(tx)
    }
    return readAnnotation(tx, userId, collectionId)
  })
}

/** The ids of a user's tags, as a subquery. */
const ownTagIds = (userId: string) =>
  sql`(SELECT ${tags.id} FROM ${tags} WHERE ${tags.userId} = ${userId})`

/**
 * A user's tag by name, made if they have none. One nothing uses (no
 * collection, no folder filter) goes the next time tags are pruned.
 */
export function ensureTag(tx: Executor, userId: string, raw: string): Tag {
  const name = checkTagName(raw, 'invalid_tag')
  tx.insert(tags)
    .values({ id: newId(), userId, name })
    .onConflictDoNothing()
    .run()
  return ownTag(tx, userId, name)!
}

/**
 * Put one more of a user's tags on a collection: an existing one by id, or
 * one by name, made if new. Their other tags stay.
 */
export function addTag(
  db: Database,
  userId: string,
  collectionId: string,
  tag: { id: string } | { name: string },
): Annotation {
  return db.transaction((tx) => {
    const before = readAnnotation(tx, userId, collectionId)
    const id =
      'name' in tag
        ? ensureTag(tx, userId, tag.name).id
        : UUID.test(tag.id)
          ? ownTag(tx, userId, tag.id)?.id
          : undefined
    if (!id) throw new AppError('not_found')
    if (before.tags.some((t) => t.id === id)) return before
    if (before.tags.length >= MAX_TAGS) throw new AppError('invalid_annotation')
    tx.insert(collectionTags).values({ collectionId, tagId: id }).run()
    return readAnnotation(tx, userId, collectionId)
  })
}

/** Take one of a user's tags off a collection; a tag left unused goes. */
export function removeTag(
  db: Database,
  userId: string,
  collectionId: string,
  tagId: string,
): Annotation {
  return db.transaction((tx) => {
    readAnnotation(tx, userId, collectionId)
    tx.delete(collectionTags)
      .where(
        and(
          eq(collectionTags.collectionId, collectionId),
          eq(collectionTags.tagId, tagId),
          inArray(collectionTags.tagId, ownTagIds(userId)),
        ),
      )
      .run()
    pruneTags(tx)
    return readAnnotation(tx, userId, collectionId)
  })
}
