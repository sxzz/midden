import { afterEach, expect, test } from 'vitest'
import { tags } from '#db/schema.ts'
import { testContext } from '#testing/context.ts'
import { adminId } from '#users/users.ts'
import { createApi, SESSION_COOKIE } from './app.ts'
import { createSession } from './sessions.ts'

const WEB = 'https://midden.test/'
const ORIGIN = new URL(WEB).origin

let ctx: ReturnType<typeof testContext> | undefined
afterEach(async () => {
  await ctx?.queue.stop()
  ctx = undefined
})

function setup() {
  ctx = testContext()
  const stopping = new AbortController()
  const app = createApi({
    ctx,
    webAppUrl: WEB,
    stopping: stopping.signal,
    version: 'abc123',
  })
  const session = createSession(ctx.db, adminId(ctx.db))
  const call = (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        Cookie: `${SESSION_COOKIE}=${session}`,
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    })
  return { app, call, stop: () => stopping.abort() }
}

test('names its build on every answer, and answers /health without a login', async () => {
  const { app, call } = setup()
  const read = await call('/tags')
  expect(read.status).toBe(200)
  expect(read.headers.get('X-Midden-Version')).toBe('abc123')
  expect(read.headers.get('Access-Control-Expose-Headers')).toContain(
    'X-Midden-Version',
  )
  const health = await app.request('/health', { headers: { Origin: ORIGIN } })
  expect(health.status).toBe(204)
  expect(health.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
})

test('shutting down, new requests get a 503 that says it is upgrading, readable from the web app', async () => {
  const { app, call, stop } = setup()
  stop()
  for (const answer of [
    await call('/tags'),
    await call('/tags', { method: 'POST', body: '{"name":"x"}' }),
    await app.request('/health', { headers: { Origin: ORIGIN } }),
  ]) {
    expect(answer.status).toBe(503)
    expect(answer.headers.get('Retry-After')).toBe('30')
    expect(answer.headers.get('X-Midden-Upgrading')).toBe('1')
    expect(answer.headers.get('Connection')).toBe('close')
    // Cross-origin, the web app reads the status, the body and the header.
    expect(answer.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
    expect(answer.headers.get('Access-Control-Expose-Headers')).toContain(
      'X-Midden-Upgrading',
    )
    expect(await answer.json()).toEqual({
      error: '服务器正在升级，请稍后再试',
      code: 'upgrading',
    })
  }
  // Nothing was written: the tag request never ran.
  expect(ctx!.db.select().from(tags).all()).toEqual([])
  // A preflight is still answered, so the request after it can read the 503.
  const preflight = await app.request('/tags', {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' },
  })
  expect(preflight.status).toBe(204)
})
