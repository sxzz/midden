// Time what reads the platform's state of collections on a copy of a real
// database: the list filtered by it, its counts, the query language's
// `state:`, plain list pages (which show each row's state) and the capture
// records (which tell a failure that saw a known state).
//
//   node scripts/bench-source-state.ts <db> [runs=7]
//
// Opening it applies pending migrations: point it at a copy.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { FsBlobStore } from '#blob/fs-store.ts'
import { MediaSigner } from '#blob/signer.ts'
import { listRecords } from '#capture/updates.ts'
import { openDatabase } from '#db/client.ts'
import { countCollections, listCollections } from '#library/list.ts'
import { Platforms } from '#platforms/registry.ts'
import { createXPlatform } from '#platforms/x/index.ts'
import { compileQuery } from '#query/compile.ts'
import { adminPrincipal } from '#testing/principals.ts'
import type { Reader } from '#library/views.ts'

const [file, runsArg = '7'] = process.argv.slice(2)
if (!file) {
  console.error('usage: bench-source-state.ts <db> [runs]')
  process.exit(2)
}
const runs = Number(runsArg)
const db = openDatabase(file)
const blobs = new FsBlobStore(
  mkdtempSync(path.join(tmpdir(), 'midden-bench-')),
  new MediaSigner({ secret: new TextEncoder().encode('bench') }),
)
const ctx = { db, blobs } as unknown as Reader

function time(label: string, run: () => unknown) {
  let result = run()
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const at = performance.now()
    result = run()
    samples.push(performance.now() - at)
  }
  samples.sort((a, b) => a - b)
  const size =
    typeof result === 'number'
      ? result
      : Array.isArray((result as { items?: unknown[] })?.items)
        ? (result as { items: unknown[] }).items.length
        : ''
  console.log(
    `${label.padEnd(40)} median ${samples[Math.floor(runs / 2)]!.toFixed(1).padStart(8)} ms  ${size}`,
  )
}

const types = new Platforms([createXPlatform()]).types()
/** The list as the library's route gives it for a query. */
function queried(q: string, base: { entityType: string }) {
  const compiled = compileQuery(q, {
    db,
    types,
    principal: adminPrincipal(db),
    kind: 'all',
    filter: base,
    scoped: true,
  })!
  return listCollections(
    ctx,
    compiled.filter,
    undefined,
    undefined,
    undefined,
    compiled.extra,
  )
}

const total = (counts: unknown) =>
  Object.values(counts as Record<string, number>).reduce(
    (sum, n) => sum + (typeof n === 'number' ? n : 0),
    0,
  )

const posts = { entityType: 'x.post' }
const profiles = { entityType: 'x.profile' }
const states = process.env.STATES?.split(',') ?? ['deleted', 'suspended']
for (const state of states) {
  for (const [tab, base] of [
    ['posts', posts],
    ['profiles', profiles],
  ] as const) {
    time(`list ${tab} source_state=${state}`, () =>
      listCollections(ctx, { ...base, sourceState: state }),
    )
    time(`list ${tab} state:${state}`, () => queried(`state:${state}`, base))
    time(`list ${tab} state:${state} OR is:quote`, () =>
      queried(`state:${state} OR is:quote`, base),
    )
    time(`count ${tab} source_state=${state}`, () =>
      total(countCollections(db, { ...base, sourceState: state })),
    )
  }
}
time('list posts', () => listCollections(ctx, posts))
time('list profiles', () => listCollections(ctx, profiles))
time('list posts, 200', () =>
  listCollections(ctx, posts, undefined, undefined, 200),
)
time('records page', () => listRecords(db, undefined, undefined))
