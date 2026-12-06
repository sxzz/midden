import { Buffer } from 'node:buffer'
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import {
  rawGarbage,
  rawPackDirty,
  rawPacks,
  sourceResponses,
} from '#db/schema.ts'
import {
  decompressBody,
  entryFrame,
  PACK_BYTES,
  PackBuilder,
  type PackEntry,
} from './pack.ts'
import { isLegacy, markDirty } from './responses.ts'
import { packKey, RawRateLimitError, type RawStore } from './store.ts'
import { describe, RAW_PACKS_LOCK, type PackKind } from './upload.ts'
import type { CaptureContext } from '#capture/context.ts'
import type { Executor } from '#db/client.ts'

// Objects stay a day after their last row went, as media files do: a
// database restored to a moment before still finds them.
const RAW_GRACE = 24 * 60 * 60_000
// A pack that lost entries is looked at this long after the first loss,
// so that the losses of an hour make one rewrite.
const DIRTY_WAIT = 60 * 60_000
const BATCH = 100

const now = (ctx: CaptureContext) => ctx.now?.() ?? Date.now()

/**
 * Delete the objects of bodies stored on their own (before packs) that no
 * row needs any more, a day after their last such row went: rows of the
 * same body that were packed since point to the pack instead. A key used
 * again meanwhile is kept. Returns the objects deleted.
 */
export async function collectRawGarbage(ctx: CaptureContext): Promise<number> {
  const raw = ctx.raw
  if (!raw) return 0
  const at = now(ctx)
  const due = ctx.db
    .select()
    .from(rawGarbage)
    .where(
      and(
        lte(rawGarbage.since, new Date(at - RAW_GRACE)),
        or(isNull(rawGarbage.retryAt), lte(rawGarbage.retryAt, new Date(at))),
      ),
    )
    .limit(BATCH)
    .all()
  let deleted = 0
  const failures: unknown[] = []
  for (const garbage of due) {
    // Nothing makes a row need its object again: new bodies go to packs.
    const used = ctx.db
      .select({ id: sourceResponses.id })
      .from(sourceResponses)
      .where(and(eq(sourceResponses.sha256, garbage.key), isLegacy))
      .get()
    if (!used) {
      try {
        await raw.delete(garbage.key)
        deleted++
      } catch (error) {
        // The bucket is pausing: the next pass tries again, no attempt lost.
        if (error instanceof RawRateLimitError) break
        failures.push(
          new Error(`raw ${garbage.key}: ${describe(error)}`, { cause: error }),
        )
        ctx.db
          .update(rawGarbage)
          .set({
            attempts: garbage.attempts + 1,
            retryAt: new Date(
              at + Math.min(60_000 * 2 ** garbage.attempts, RAW_GRACE),
            ),
          })
          .where(eq(rawGarbage.key, garbage.key))
          .run()
        continue
      }
    }
    ctx.db.delete(rawGarbage).where(eq(rawGarbage.key, garbage.key)).run()
  }
  if (failures.length) throw new AggregateError(failures, 'raw garbage')
  return deleted
}

/** A pack's entries some row still points to, with their sizes. */
function liveEntries(db: Executor, packId: number): PackEntry[] {
  return db
    .select({
      sha256: sourceResponses.sha256,
      offset: sourceResponses.packOffset,
      length: sourceResponses.packLength,
      size: sql<number>`max(${sourceResponses.size})`.mapWith(Number),
    })
    .from(sourceResponses)
    .where(eq(sourceResponses.packId, packId))
    .groupBy(sourceResponses.packOffset)
    .orderBy(asc(sourceResponses.packOffset))
    .all()
    .map((entry) => ({
      ...entry,
      offset: entry.offset!,
      length: entry.length!,
    }))
}

/** What a pass over the packs did. */
export interface PacksCollected {
  /** Packs that lost every entry, or were rewritten. */
  retired: number
  /** New packs written with the live entries of others. */
  written: number
  /** Objects deleted: retired a day ago, or never finished. */
  deleted: number
}

type Pack = typeof rawPacks.$inferSelect

/**
 * Keep the packs to what rows use, from maintenance. Under
 * `RAW_PACKS_LOCK`, so no upload is under way:
 *
 * - a pending pack is an upload that never finished: its object goes;
 * - an hour after a pack first lost entries, it is retired when no entry
 *   is left, and rewritten without the dead ones when a removed
 *   collection's bodies are among them or half its bytes are dead: the
 *   live entries of such packs of a kind go together into new packs, and
 *   their rows point there; otherwise it stays as it is until it loses
 *   more;
 * - a pack retired a day ago is deleted.
 *
 * A rewrite that fails is tried again an hour later; one that meets the
 * bucket's pause ends the pass.
 */
export function collectRawPacks(
  ctx: CaptureContext,
  signal?: AbortSignal,
): Promise<PacksCollected> {
  const done: PacksCollected = { retired: 0, written: 0, deleted: 0 }
  const raw = ctx.raw
  if (!raw) return Promise.resolve(done)
  return ctx.mediaLocks.run(RAW_PACKS_LOCK, async () => {
    try {
      await collect(ctx, raw, done, signal)
    } catch (error) {
      if (!(error instanceof RawRateLimitError)) throw error
    }
    if (done.retired || done.written || done.deleted)
      ctx.logger.info({ ...done }, 'raw packs collected')
    return done
  })
}

async function collect(
  ctx: CaptureContext,
  raw: RawStore,
  done: PacksCollected,
  signal?: AbortSignal,
): Promise<void> {
  const at = now(ctx)
  const stale = ctx.db
    .select()
    .from(rawPacks)
    .where(
      or(
        eq(rawPacks.state, 'pending'),
        and(
          eq(rawPacks.state, 'retired'),
          lte(rawPacks.retiredAt, new Date(at - RAW_GRACE)),
        ),
      ),
    )
    .limit(BATCH)
    .all()
  for (const pack of stale) {
    await raw.deletePack(pack.key)
    ctx.db.delete(rawPacks).where(eq(rawPacks.id, pack.id)).run()
    done.deleted++
  }

  const dirty = ctx.db
    .select({ pack: rawPacks, removed: rawPackDirty.removed })
    .from(rawPackDirty)
    .innerJoin(rawPacks, eq(rawPacks.id, rawPackDirty.packId))
    .where(lte(rawPackDirty.since, new Date(at - DIRTY_WAIT)))
    .orderBy(asc(rawPackDirty.since))
    .limit(BATCH)
    .all()
  const rewrite = new Map<PackKind, Pack[]>()
  for (const { pack, removed } of dirty) {
    const live = liveEntries(ctx.db, pack.id)
    if (!live.length) {
      retire(ctx, [pack.id], at)
      done.retired++
      continue
    }
    const liveBytes = live.reduce((sum, entry) => sum + entry.length, 0)
    const dead = pack.entryBytes - liveBytes
    if (dead > 0 && (removed || dead * 2 >= pack.entryBytes))
      rewrite.set(pack.kind, [...(rewrite.get(pack.kind) ?? []), pack])
    else
      ctx.db.delete(rawPackDirty).where(eq(rawPackDirty.packId, pack.id)).run()
  }
  for (const [kind, packs] of rewrite) {
    try {
      await rewritePacks(ctx, raw, kind, packs, done, signal)
    } catch (error) {
      if (error instanceof RawRateLimitError) throw error
      ctx.logger.error(
        { kind, packs: packs.map((pack) => pack.key), err: error },
        'raw pack rewrite failed; trying again in an hour',
      )
      postpone(
        ctx,
        packs.map((pack) => pack.id),
      )
    }
  }
}

/** Look at these packs again an hour from now. */
function postpone(ctx: CaptureContext, ids: number[]): void {
  ctx.db
    .update(rawPackDirty)
    .set({ since: new Date(now(ctx)) })
    .where(inArray(rawPackDirty.packId, ids))
    .run()
}

/** No row uses these packs any more: deleted a day from now. */
function retire(ctx: CaptureContext, ids: number[], at: number): void {
  ctx.db.transaction((tx) => {
    tx.update(rawPacks)
      .set({ state: 'retired', retiredAt: new Date(at) })
      .where(inArray(rawPacks.id, ids))
      .run()
    tx.delete(rawPackDirty).where(inArray(rawPackDirty.packId, ids)).run()
  })
}

/**
 * Copy the live entries of these packs into new packs, each checked
 * against its hash on the way, then, in one transaction, point their rows
 * there and retire the old packs. Uploaded before anything points to them:
 * a pass that stops halfway leaves pending packs, whose objects go.
 */
async function rewritePacks(
  ctx: CaptureContext,
  raw: RawStore,
  kind: PackKind,
  packs: Pack[],
  done: PacksCollected,
  signal?: AbortSignal,
): Promise<void> {
  const written: { id: number; moves: Move[] }[] = []
  let builder = new PackBuilder()
  let moves: Move[] = []
  const flush = async () => {
    if (!builder.entries.length) return
    const bytes = builder.finish()
    const key = packKey()
    const id = ctx.db
      .insert(rawPacks)
      .values({
        key,
        kind,
        state: 'pending',
        entries: builder.entries.length,
        entryBytes: builder.bytes,
        size: bytes.length,
        createdAt: new Date(now(ctx)),
      })
      .returning({ id: rawPacks.id })
      .get().id
    await raw.putPack(key, bytes, { entries: builder.entries.length, signal })
    written.push({ id, moves })
    builder = new PackBuilder()
    moves = []
  }
  const read: Pack[] = []
  for (const pack of packs) {
    let frames: { entry: PackEntry; frame: Buffer }[]
    try {
      const bytes = await raw.getPack(pack.key, signal)
      frames = liveEntries(ctx.db, pack.id).map((entry) => {
        // A copy, so the old pack's bytes can go once read.
        const frame = Buffer.from(entryFrame(bytes, entry))
        decompressBody(frame, entry.sha256)
        return { entry, frame }
      })
    } catch (error) {
      if (error instanceof RawRateLimitError) throw error
      // This pack alone waits: the others are rewritten.
      ctx.logger.error(
        { key: pack.key, err: error },
        'raw pack cannot be read for a rewrite; trying again in an hour',
      )
      postpone(ctx, [pack.id])
      continue
    }
    read.push(pack)
    for (const { entry, frame } of frames) {
      if (builder.entries.length && builder.bytes + frame.length > PACK_BYTES)
        await flush()
      moves.push({
        from: pack.id,
        offset: entry.offset,
        to: builder.add(entry.sha256, frame, entry.size),
      })
    }
  }
  await flush()
  if (!read.length) return
  const at = new Date(now(ctx))
  ctx.db.transaction((tx) => {
    for (const pack of written) {
      tx.update(rawPacks)
        .set({ state: 'live' })
        .where(eq(rawPacks.id, pack.id))
        .run()
      for (const move of pack.moves)
        tx.update(sourceResponses)
          .set({
            packId: pack.id,
            packOffset: move.to.offset,
            packLength: move.to.length,
          })
          .where(
            and(
              eq(sourceResponses.packId, move.from),
              eq(sourceResponses.packOffset, move.offset),
            ),
          )
          .run()
    }
    const old = read.map((pack) => pack.id)
    tx.update(rawPacks)
      .set({ state: 'retired', retiredAt: at })
      .where(inArray(rawPacks.id, old))
      .run()
    tx.delete(rawPackDirty).where(inArray(rawPackDirty.packId, old)).run()
    // Rows deleted while the packs were rewritten left entries dead in the
    // new ones.
    markDirty(
      tx,
      sql`SELECT p.id AS pack_id FROM ${rawPacks} p
        WHERE p.id IN (SELECT value FROM json_each(${JSON.stringify(written.map((pack) => pack.id))}))
          AND p.entries > (SELECT count(DISTINCT pack_offset) FROM ${sourceResponses}
            WHERE pack_id = p.id)`,
      true,
      at,
    )
  })
  done.retired += read.length
  done.written += written.length
}

interface Move {
  from: number
  offset: number
  to: PackEntry
}
