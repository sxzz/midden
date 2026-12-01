// What the worker is doing outside a job, for its logs: the timer whose
// sweep is running (`runtime/worker.ts`), or a step of maintenance. A slow
// write transaction outside a job names it, where it named nothing before.
import { AsyncLocalStorage } from 'node:async_hooks'

const store = new AsyncLocalStorage<string>()

/** Run `fn` (and what it awaits) as the task `name`. */
export function withTask<T>(name: string, fn: () => T): T {
  return store.run(name, fn)
}

/** The innermost task running, if any. */
export function currentTask(): string | undefined {
  return store.getStore()
}
