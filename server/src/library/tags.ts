import { and, eq, ne, sql } from 'drizzle-orm'
import { collectionTags, tags } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { checkTagName, type Tag } from './annotations.ts'
import { dropExcludedWanted, rewriteFolderQueries } from './folder-query.ts'
import type { Database, Transaction } from '#db/client.ts'

export interface TagRename {
  /** The tag under its new name; the one merged into when `merged`. */
  tag: Tag
  /** Whether another tag already had the name and took this one's place. */
  merged: boolean
  /** Collections the merge tagged that did not carry the surviving tag. */
  moved: number
}

/** One of a user's tags; anyone else's is as good as none. */
function find(tx: Transaction, userId: string, id: string): Tag {
  const tag = tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.id, id), eq(tags.userId, userId)))
    .get()
  if (!tag) throw new AppError('not_found')
  return tag
}

/**
 * Point every folder query that names the tag at `into` instead, or drop
 * it when there is none (from its AND, its OR, its `-`). Only its user's
 * folders can name it.
 */
function rewriteFolders(tx: Transaction, id: string, into?: string) {
  rewriteFolderQueries(tx, (leaf) => {
    if (leaf.type !== 'atom' || leaf.key !== 'tag' || leaf.value !== id) return
    return into ? { ...leaf, value: into } : null
  })
  // A merge that leaves a tag both wanted and excluded: wanting it wins,
  // the folder was about it.
  if (into) dropExcludedWanted(tx, into)
}

/**
 * Rename one of a user's tags. Filters and folders name tags by id, so they
 * keep working. When another of their tags has the name already, the two
 * become one: the other tag survives, takes this one's collections and
 * folders, and this one goes away.
 */
export function renameTag(
  db: Database,
  userId: string,
  id: string,
  raw: string,
): TagRename {
  const name = checkTagName(raw, 'invalid_tag')
  return db.transaction((tx) => {
    find(tx, userId, id)
    const into = tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(and(eq(tags.userId, userId), eq(tags.name, name), ne(tags.id, id)))
      .get()
    if (!into) {
      tx.update(tags).set({ name }).where(eq(tags.id, id)).run()
      return { tag: { id, name }, merged: false, moved: 0 }
    }
    const moved = tx
      .insert(collectionTags)
      .select(
        tx
          .select({
            collectionId: collectionTags.collectionId,
            tagId: sql<string>`CAST(${into.id} AS TEXT)`.as('tag_id'),
          })
          .from(collectionTags)
          .where(eq(collectionTags.tagId, id)),
      )
      .onConflictDoNothing()
      .run().changes
    rewriteFolders(tx, id, into.id)
    // Its associations go with it; counts by filter are cached until the
    // next write, which this is.
    tx.delete(tags).where(eq(tags.id, id)).run()
    return { tag: into, merged: true, moved: Number(moved) }
  })
}

/**
 * Delete one of a user's tags, take it off every collection and out of
 * every folder filter that names it.
 */
export function deleteTag(db: Database, userId: string, id: string): void {
  db.transaction((tx) => {
    find(tx, userId, id)
    rewriteFolders(tx, id)
    tx.delete(tags).where(eq(tags.id, id)).run()
  })
}
