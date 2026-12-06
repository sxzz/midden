import { sql } from 'drizzle-orm'
import { rawPacks, sourceResponses } from '#db/schema.ts'
import type { Database } from '#db/client.ts'
import type { RawStore } from './store.ts'

// As long as objects whose last row went are kept: an object newer than
// this may be one a running worker has just stored.
const GRACE = 24 * 60 * 60_000

/**
 * `raw-packs reconcile`: compare the packs in the bucket with the database,
 * after restoring an older copy of it. Lists packs the database does not
 * know (stored after the moment restored to; deleted with `--delete` once a
 * day old) and packs it points to that are gone (their rows' bodies cannot
 * be read). One LIST request per thousand packs, each a Class A operation.
 * Exit code 1 when some pack the database uses is missing.
 */
export async function reconcileRawPacks(
  db: Database,
  raw: RawStore,
  out: { print: (line: string) => void; error: (line: string) => void },
  options: { delete?: boolean; now: number },
): Promise<number> {
  const listed = await raw.listPacks()
  const known = new Map(
    db
      .select({ key: rawPacks.key, state: rawPacks.state })
      .from(rawPacks)
      .all()
      .map((pack) => [pack.key, pack.state]),
  )
  let unknown = 0
  let deleted = 0
  for (const object of listed) {
    if (known.has(object.key)) continue
    unknown++
    const old = object.lastModified.getTime() <= options.now - GRACE
    if (options.delete && old) {
      await raw.deletePack(object.key)
      deleted++
    }
    out.print(
      `unknown\t${object.key}\t${object.size}\t${object.lastModified.toISOString()}${options.delete ? (old ? '\tdeleted' : '\tkept: less than a day old') : ''}`,
    )
  }
  const inBucket = new Set(listed.map((object) => object.key))
  const missing = db.all<{ key: string; rows: number }>(sql`
    SELECT p.key AS key, (SELECT count(*) FROM ${sourceResponses} r
      WHERE r.pack_id = p.id) AS rows
    FROM ${rawPacks} p WHERE p.state = 'live'`)
  let lost = 0
  for (const pack of missing) {
    if (inBucket.has(pack.key)) continue
    lost++
    out.print(`missing\t${pack.key}\t${Number(pack.rows)} rows`)
  }
  out.error(
    `${listed.length} packs in the bucket, ${unknown} unknown${options.delete ? ` (${deleted} deleted)` : ''}, ${lost} missing`,
  )
  return lost ? 1 : 0
}
