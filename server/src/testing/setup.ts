import { afterEach, expect, vi } from 'vitest'
import { loadLangModel } from '#lang/detect.ts'
import { checkRevisionGraphs, rememberWritten } from './revision-digests.ts'

// Every revision written keeps its whole payload here, so that after each
// test its graph, put back together from the entity tables, can be held
// against it (`revision-digests.ts`).
vi.mock('#capture/graph-skeleton.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('#capture/graph-skeleton.ts')>()
  return {
    ...actual,
    storedPayload: (payload: Parameters<typeof actual.storedPayload>[0]) => {
      const stored = actual.storedPayload(payload)
      rememberWritten(stored, payload)
      return stored
    },
  }
})

await loadLangModel()

afterEach(() => {
  expect(checkRevisionGraphs()).toEqual([])
})
