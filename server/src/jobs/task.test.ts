import { setTimeout as sleep } from 'node:timers/promises'
import { expect, test } from 'vitest'
import { currentTask, withTask } from './task.ts'

test('a task is named through what it awaits, the innermost first', async () => {
  expect(currentTask()).toBeUndefined()
  const seen: (string | undefined)[] = []
  await withTask('maintenance', async () => {
    seen.push(currentTask())
    await withTask('maintenance: raw responses', async () => {
      await sleep(1)
      seen.push(currentTask())
    })
    seen.push(currentTask())
  })
  expect(seen).toEqual([
    'maintenance',
    'maintenance: raw responses',
    'maintenance',
  ])
  expect(currentTask()).toBeUndefined()
})
