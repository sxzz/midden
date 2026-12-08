import { randomBytes } from 'node:crypto'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { newId } from '#db/id.ts'
import { folders, slugKey as keyOf, library, shares } from '#db/schema.ts'
import { AppError } from '#errors.ts'
import { adminId } from '#users/users.ts'
import {
  catalogTypes,
  folderSelection,
  type FolderSelection,
} from './folder-query.ts'
import { isUUID } from './read.ts'
import { collectionScope, folderScope, type ShareScope } from './share-scope.ts'
import type { Database, Executor } from '#db/client.ts'
import type { Types } from '#query/compile.ts'

export type ShareTarget = 'folder' | 'collection'

/** A public link as its owner sees it. */
export interface Share {
  id: string
  /** The public address: random, or set by the owner. */
  slug: string
  target: ShareTarget
  target_id: string
  /** The folder's name, for a folder. */
  name?: string
  created_at: string
}

/** 18 random bytes: 144 bits, 24 characters of base64url. */
const SLUG_BYTES = 18
// One emoji: a pictograph shown as emoji (by default, or asked for with
// U+FE0F, or by a skin tone after it), or a keycap, then an optional skin
// tone, variation selector and tag sequence (subdivision flags). A flag is
// two regional indicators, each an emoji here.
const EMOJI = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=[\uFE0F\p{Emoji_Modifier}])|[#*]\uFE0F?\u20E3)\p{Emoji_Modifier}?[\uFE0E\uFE0F]?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?`
// A letter or digit of any script with its combining marks, or an emoji
// with what a ZWJ joins to it.
const UNIT = String.raw`(?:[\p{L}\p{N}]\p{M}*|${EMOJI}(?:\u200D${EMOJI})*)`
/**
 * A slug the owner picks: words of letters, digits (with their combining
 * marks) and emoji, joined by single `-`, 2 to 64 code points or a single
 * emoji. No spaces, punctuation or other symbols. Guessable by design. The
 * web app checks the same form (`web/src/slug.ts`).
 */
const CUSTOM_SLUG = new RegExp(`^${UNIT}+(?:-${UNIT}+)*$`, 'u')
const HAS_EMOJI = new RegExp(EMOJI, 'u')
const MIN_LENGTH = 2
const MAX_LENGTH = 64
const VARIATION_SELECTORS = /[\u{FE0E}\u{FE0F}]/gu

/**
 * The spelling a slug is stored in: NFC, lowercase where the script has
 * case, so `Cats` and `cats`, or a decomposed and a composed `が`, are one
 * address. Lowercasing may decompose (`İ`), hence NFC again. Emoji keep the
 * variation selectors typed; `slugKey` drops them.
 */
export const normalizeSlug = (slug: string) =>
  slug.normalize('NFC').toLowerCase().normalize('NFC')

/**
 * What two slugs are compared by, as the unique index does (`slugKey` in
 * the schema): without emoji variation selectors, so `🐱` and `🐱\uFE0F` are
 * the same slug.
 */
export const slugKey = (slug: string) =>
  slug.replaceAll(VARIATION_SELECTORS, '')

/**
 * Whether a slug has the custom form, as stored: normalized, and counted
 * in code points. A random slug never has it (see `randomSlug`), which
 * keeps the two kinds apart: one with an uppercase letter or `_` is random.
 */
export function isCustomSlug(slug: string): boolean {
  const length = [...slug].length
  return (
    (length >= MIN_LENGTH || HAS_EMOJI.test(slug)) &&
    length <= MAX_LENGTH &&
    CUSTOM_SLUG.test(slug) &&
    slug === normalizeSlug(slug)
  )
}

type Row = typeof shares.$inferSelect

function view(row: Row, name?: string): Share {
  return {
    id: row.id,
    slug: row.slug,
    target: row.targetKind,
    target_id: row.targetId,
    ...(name === undefined ? {} : { name }),
    created_at: row.createdAt.toISOString(),
  }
}

function folderRow(db: Executor, id: string) {
  return isUUID(id)
    ? db.select().from(folders).where(eq(folders.id, id)).get()
    : undefined
}

function isSaved(db: Executor, id: string): boolean {
  return (
    isUUID(id) &&
    !!db
      .select({ id: library.collectionId })
      .from(library)
      .where(eq(library.collectionId, id))
      .get()
  )
}

/** Whether the target still exists: a folder, or a collection still saved. */
function targetExists(db: Executor, row: Row): boolean {
  return row.targetKind === 'folder'
    ? !!folderRow(db, row.targetId)
    : isSaved(db, row.targetId)
}

const active = () => isNull(shares.revokedAt)

/** The live link with this slug, compared by key (`slugKey`). */
const liveRow = (db: Executor, slug: string) =>
  db
    .select()
    .from(shares)
    .where(and(eq(keyOf(shares.slug), slugKey(slug)), active()))
    .get()

/** Whether a live link other than `except` uses this slug, by key. */
function slugTaken(db: Executor, slug: string, except?: string): boolean {
  const row = liveRow(db, slug)
  return !!row && row.id !== except
}

/**
 * A random slug no live link uses. It never has the custom form (all
 * lowercase letters, digits and single inner dashes: about one in 500 000
 * would), so the two kinds of slug tell themselves apart.
 */
function randomSlug(db: Executor): string {
  for (;;) {
    const slug = randomBytes(SLUG_BYTES).toString('base64url')
    if (!isCustomSlug(slug) && !slugTaken(db, slug)) return slug
  }
}

/**
 * Share one of a user's folders (the admin's when not given: only they
 * share) or a saved collection. A target has at most one live link: sharing
 * it again returns that link. Anyone else's folder is as good as none: it
 * is theirs alone.
 */
export function createShare(
  db: Database,
  input: { target: ShareTarget; id: string; userId?: string },
): Share {
  if (
    input.target === 'folder'
      ? folderRow(db, input.id)?.userId !== (input.userId ?? adminId(db))
      : !isSaved(db, input.id)
  )
    throw new AppError('not_found')
  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(shares)
      .where(
        and(
          eq(shares.targetKind, input.target),
          eq(shares.targetId, input.id),
          active(),
        ),
      )
      .get()
    const row =
      existing ??
      tx
        .insert(shares)
        .values({
          id: newId(),
          slug: randomSlug(tx),
          targetKind: input.target,
          targetId: input.id,
        })
        .returning()
        .get()
    return view(
      row,
      input.target === 'folder' ? folderRow(tx, input.id)?.name : undefined,
    )
  })
}

/** Every live link, oldest first. */
function activeShares(db: Executor): Share[] {
  return db
    .select({ share: shares, name: folders.name })
    .from(shares)
    .leftJoin(
      folders,
      and(eq(shares.targetKind, 'folder'), eq(folders.id, shares.targetId)),
    )
    .where(active())
    .orderBy(asc(shares.createdAt), asc(shares.id))
    .all()
    .filter(({ share }) => targetExists(db, share))
    .map(({ share, name }) => view(share, name ?? undefined))
}

/**
 * Live links, or only those that make this collection public: its own,
 * a folder that holds it, a shared profile listing it.
 */
export function listShares(
  db: Executor,
  collection?: string,
  types: Types = catalogTypes(db),
): Share[] {
  const all = activeShares(db)
  if (collection === undefined) return all
  if (!isUUID(collection)) return []
  return all.filter(
    (share) =>
      scopeOf(db, share.target, share.target_id, types)?.contains([collection])
        .size,
  )
}

/** Stop a link; its address reads as never having existed. */
export function revokeShare(db: Executor, id: string): void {
  const row = isUUID(id)
    ? db
        .update(shares)
        .set({ revokedAt: new Date() })
        .where(and(eq(shares.id, id), active()))
        .returning()
        .get()
    : undefined
  if (!row) throw new AppError('not_found')
}

/**
 * Give a live link another slug, or a new random one when `slug` is null.
 * The old slug stops working at once; there are no aliases. A slug another
 * live link uses is a conflict; one only revoked or replaced links used is
 * free again.
 */
export function setShareSlug(
  db: Database,
  id: string,
  slug: string | null,
): Share {
  // Stored normalized, so `Cats` sets `cats`; uniqueness compares keys, so
  // `🐱\uFE0F` taken makes `🐱` taken, and a link may switch between the two.
  const wanted = slug === null ? null : normalizeSlug(slug)
  if (wanted !== null && !isCustomSlug(wanted))
    throw new AppError('invalid_slug')
  return db.transaction((tx) => {
    const row = isUUID(id)
      ? tx
          .select()
          .from(shares)
          .where(and(eq(shares.id, id), active()))
          .get()
      : undefined
    if (!row || !targetExists(tx, row)) throw new AppError('not_found')
    let next = row
    if (wanted !== row.slug) {
      if (wanted !== null && slugTaken(tx, wanted, row.id))
        throw new AppError('conflict', '这个链接已被其他公开分享使用')
      next = tx
        .update(shares)
        .set({ slug: wanted ?? randomSlug(tx) })
        .where(eq(shares.id, row.id))
        .returning()
        .get()!
    }
    return view(
      next,
      next.targetKind === 'folder'
        ? folderRow(tx, next.targetId)?.name
        : undefined,
    )
  })
}

/**
 * Stop the links of folders and collections that are gone, so saving the
 * collection again later does not bring an old address back.
 */
export function revokeOrphanedShares(db: Executor): void {
  db.run(sql`UPDATE shares SET revoked_at = ${Date.now()}
    WHERE revoked_at IS NULL AND (
      (target_kind = 'folder'
        AND target_id NOT IN (SELECT id FROM folders))
      OR (target_kind = 'collection'
        AND target_id NOT IN (SELECT collection_id FROM library)))`)
}

function scopeOf(
  db: Executor,
  target: ShareTarget,
  id: string,
  types: Types,
): ShareScope | undefined {
  if (target === 'collection') return collectionScope(db, id)
  const folder = folderRow(db, id)
  return folder
    ? folderScope(db, folderSelection(db, types, folder))
    : undefined
}

/** A live link as the public reads it. */
export interface OpenShare {
  /** Its slug as stored, which the one asked for may spell otherwise. */
  slug: string
  target: ShareTarget
  target_id: string
  /** The folder's name, for a folder. */
  name?: string
  /** What the folder's query selects, for a folder. */
  selection?: FolderSelection
  scope: ShareScope
}

/**
 * The live link behind a slug, as written or in its normalized spelling
 * (`/s/Cats` opens `cats`; a random slug keeps its case), either with or
 * without emoji variation selectors; `slug` says the spelling stored, for
 * the web app to show. A malformed, unknown or revoked slug, or one whose
 * target is gone, is simply not found. Any custom slug stored before the
 * current form (such as one with `--`) still opens as written.
 */
export function openShare(
  db: Executor,
  slug: string,
  types: Types = catalogTypes(db),
): OpenShare {
  const normalized = normalizeSlug(slug)
  const row =
    slug.length > 0 && [...slugKey(slug)].length <= MAX_LENGTH
      ? (liveRow(db, slug) ??
        (normalized !== slug && isCustomSlug(normalized)
          ? liveRow(db, normalized)
          : undefined))
      : undefined
  if (!row || !targetExists(db, row)) throw new AppError('not_found')
  const folder =
    row.targetKind === 'folder' ? folderRow(db, row.targetId) : undefined
  const selection = folder ? folderSelection(db, types, folder) : undefined
  return {
    slug: row.slug,
    target: row.targetKind,
    target_id: row.targetId,
    ...(folder ? { name: folder.name, selection } : {}),
    scope: selection
      ? folderScope(db, selection)
      : collectionScope(db, row.targetId),
  }
}
