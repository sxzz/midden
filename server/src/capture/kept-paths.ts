import { and, desc, eq, sql } from 'drizzle-orm'
import { entities, entityVersions } from '#db/schema.ts'
import { valueAt } from './metrics.ts'
import type { Executor } from '#db/client.ts'
import type { Platforms } from '#platforms/registry.ts'
import type { PayloadEntity } from './payload.ts'

/** Per entity type, the paths its adapter declares kept (`EntityType.keptPaths`). */
export function keptPaths(
  platforms: Platforms,
  adapterId: string,
): Record<string, string[]> {
  const platform = platforms
    .all()
    .find((p) => p.description.adapterId === adapterId)
  const paths: Record<string, string[]> = {}
  for (const type of platform?.description.entityTypes ?? [])
    if (type.keptPaths?.length) paths[type.name] = [...type.keptPaths]
  return paths
}

/** Sets `value` at `pointer` in `data`, making the objects on the way. */
function setAt(data: Record<string, unknown>, pointer: string, value: unknown) {
  const parts = pointer
    .slice(1)
    .split('/')
    .map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'))
  let parent = data
  for (const part of parts.slice(0, -1)) {
    const next = parent[part]
    if (next === undefined) {
      const made: Record<string, unknown> = {}
      parent = parent[part] = made
    } else if (next && typeof next === 'object' && !Array.isArray(next))
      parent = next as Record<string, unknown>
    else return
  }
  parent[parts.at(-1)!] = value
}

/** A JSON pointer as an SQLite JSON path. */
function jsonPath(pointer: string): string {
  return `$${pointer
    .slice(1)
    .split('/')
    .map(
      (p) =>
        `.${JSON.stringify(p.replaceAll('~1', '/').replaceAll('~0', '~'))}`,
    )
    .join('')}`
}

/**
 * Fills, in place, the kept paths an entity's new data leaves out with the
 * entity's last stored value there: the platform said nothing about it (X's
 * verification, at times), which is no change, so the version and the
 * revision stay as they were.
 */
export function keepKnown(
  db: Executor,
  platform: string,
  paths: Record<string, string[]>,
  list: PayloadEntity[],
): void {
  for (const entity of list) {
    const missing = (paths[entity.type] ?? []).filter(
      (pointer) => valueAt(entity.data, pointer) === undefined,
    )
    if (!missing.length) continue
    const id =
      entity.id ??
      db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.platform, platform),
            eq(entities.kind, entity.type),
            eq(entities.externalId, entity.external_id),
          ),
        )
        .get()?.id
    if (!id) continue
    // Outer paths first: a filled object may already hold an inner one.
    for (const pointer of missing) {
      if (valueAt(entity.data, pointer) !== undefined) continue
      const path = jsonPath(pointer)
      // `->` gives the value as JSON, or NULL where the path is absent.
      const known = db
        .select({ json: sql<string>`${entityVersions.data} -> ${path}` })
        .from(entityVersions)
        .where(
          and(
            eq(entityVersions.entityId, id),
            sql`${entityVersions.data} -> ${path} IS NOT NULL`,
          ),
        )
        .orderBy(desc(entityVersions.createdAt), desc(entityVersions.id))
        .limit(1)
        .get()
      if (known) setAt(entity.data, pointer, JSON.parse(known.json))
    }
  }
}
