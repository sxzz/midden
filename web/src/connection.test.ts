import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  configureConnection,
  markDown,
  newVersion,
  noteAnswer,
  PROBE_TIMEOUT,
  resetConnection,
  serverDown,
  SLOW_REQUEST,
  upgrading,
  watchRequest,
} from './connection'

const fetch = vi.fn<typeof globalThis.fetch>()
/** Health checks the state asked for, in order. */
const healthChecks = () =>
  fetch.mock.calls.filter(([url]) => String(url).endsWith('/v1/health')).length

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetch)
  configureConnection({
    apiUrl: 'https://api.test',
    credentials: 'include',
    pageVersion: 'aaa',
  })
})
afterEach(async () => {
  resetConnection()
  // Lets a watch still waiting see the server back and end.
  await vi.runOnlyPendingTimersAsync()
  fetch.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const answer = (status: number, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : '{}', { status, headers })
const upgradingAnswer = () => answer(503, { 'X-Midden-Upgrading': '1' })

it('says the server is upgrading when an answer says so, and is back once the health check answers', async () => {
  fetch.mockResolvedValueOnce(upgradingAnswer())
  fetch.mockResolvedValue(answer(204))
  noteAnswer(upgradingAnswer())
  expect([serverDown.value, upgrading.value]).toEqual([true, true])
  // Asked after a second: still upgrading.
  await vi.advanceTimersByTimeAsync(1000)
  expect(healthChecks()).toBe(1)
  expect(fetch.mock.calls[0]![0]).toBe('https://api.test/v1/health')
  expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'include' })
  expect(serverDown.value).toBe(true)
  // Then two seconds later, answering.
  await vi.advanceTimersByTimeAsync(1999)
  expect(healthChecks()).toBe(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(healthChecks()).toBe(2)
  expect([serverDown.value, upgrading.value]).toEqual([false, false])
  // Nothing more is asked once it is back.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(healthChecks()).toBe(2)
})

it('a failure with no word from the server is only unreachable, and asks at growing intervals', async () => {
  fetch.mockRejectedValue(new TypeError('Failed to fetch'))
  markDown()
  expect([serverDown.value, upgrading.value]).toEqual([true, false])
  const at: number[] = []
  fetch.mockImplementation(() => {
    at.push(Date.now())
    return Promise.reject(new TypeError('Failed to fetch'))
  })
  const start = Date.now()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(at.map((t) => t - start)).toEqual([
    1000, 3000, 6000, 11_000, 16_000, 21_000,
  ])
  expect(serverDown.value).toBe(true)
  // A health check that says upgrading turns the notice into the upgrade's.
  fetch.mockResolvedValue(upgradingAnswer())
  await vi.advanceTimersByTimeAsync(5000)
  expect([serverDown.value, upgrading.value]).toEqual([true, true])
})

it('any answer of the API itself ends it at once; a proxy’s does not', () => {
  markDown()
  fetch.mockResolvedValue(answer(502))
  noteAnswer(answer(502))
  expect(serverDown.value).toBe(true)
  // A 404 of its own carries its version: the server is up.
  noteAnswer(answer(404, { 'X-Midden-Version': 'aaa' }))
  expect(serverDown.value).toBe(false)
  markDown(true)
  noteAnswer(answer(200))
  expect([serverDown.value, upgrading.value]).toEqual([false, false])
})

it('a request waiting too long asks the server, and only a failed check says it is away', async () => {
  let release = () => {}
  const pending = async () => {
    const settled = watchRequest()
    await new Promise<void>((resolve) => (release = resolve))
    settled()
  }
  // The server answers its health check: the request is only slow.
  fetch.mockResolvedValueOnce(answer(204))
  const slow = pending()
  await vi.advanceTimersByTimeAsync(SLOW_REQUEST - 1)
  expect(healthChecks()).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(healthChecks()).toBe(1)
  expect(serverDown.value).toBe(false)
  release()
  await slow
  // A request done in time asks nothing.
  const quick = pending()
  release()
  await quick
  await vi.advanceTimersByTimeAsync(SLOW_REQUEST * 2)
  expect(healthChecks()).toBe(1)
  // Held by the proxy: the health check hangs too, until its timeout.
  fetch.mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('timed out', 'TimeoutError')),
        ),
      ),
  )
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), ms)
    return controller.signal
  })
  const held = pending()
  await vi.advanceTimersByTimeAsync(SLOW_REQUEST + PROBE_TIMEOUT - 1)
  expect(serverDown.value).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect([serverDown.value, upgrading.value]).toEqual([true, false])
  release()
  await held
})

it('a build other than the first seen and the page’s own is a new version', () => {
  noteAnswer(answer(200, { 'X-Midden-Version': 'old' }))
  expect(newVersion.value).toBeUndefined()
  noteAnswer(answer(200, { 'X-Midden-Version': 'old' }))
  expect(newVersion.value).toBeUndefined()
  // The server moved to the build this page already is: nothing to load.
  noteAnswer(answer(200, { 'X-Midden-Version': 'aaa' }))
  expect(newVersion.value).toBeUndefined()
  noteAnswer(answer(200, { 'X-Midden-Version': 'bbb' }))
  expect(newVersion.value).toBe('bbb')
})

it('a server that names no build never asks for a reload', () => {
  noteAnswer(answer(200))
  noteAnswer(answer(200, { 'X-Midden-Version': 'bbb' }))
  expect(newVersion.value).toBeUndefined()
})
