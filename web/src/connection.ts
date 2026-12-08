import { shallowRef } from 'vue'
import { API_CREDENTIALS, API_URL } from './api-url'

// One state of the connection to the server, for the whole app: the API
// client (api.ts) reports what each request found, the notice at the bottom
// of the screen (AppToast) shows it, and the loads that failed read again
// once the server is back (useRetry).

/** Set by a server that is shutting down for a deploy (server `draining.ts`). */
export const UPGRADING_HEADER = 'X-Midden-Upgrading'
/** The server's build, on every answer of its API. */
export const VERSION_HEADER = 'X-Midden-Version'

/**
 * Whether the server is away (stopped for a deploy, or not reached at all)
 * as last asked: then what failed is read again by itself, at growing
 * intervals, and at once when it answers again (useRetry).
 */
export const serverDown = shallowRef(false)
/** While it is away: whether it said it is upgrading, not just unreachable. */
export const upgrading = shallowRef(false)
/**
 * A build of the server other than the one this page started with and other
 * than the page's own: the page is likely out of date.
 */
export const newVersion = shallowRef<string>()

/** A request still waiting this long makes the server be asked directly. */
export const SLOW_REQUEST = 3000
/** How long that question, and each while it is away, may take. */
export const PROBE_TIMEOUT = 3000
/** While away, how long to wait before asking again: often at first. */
export const PROBE_BACKOFF = [1000, 2000, 3000, 5000]

let healthURL = `${API_URL}/v1/health`
let credentials: RequestCredentials = API_CREDENTIALS
/** The page's own build: a server already on it needs no reload. */
let pageVersion = typeof __BUILD_VERSION__ === 'string' ? __BUILD_VERSION__ : ''
let firstVersion: string | undefined

/** Where the server's API is: as built, unless a test says otherwise. */
export function configureConnection(options: {
  apiUrl: string
  credentials: RequestCredentials
  pageVersion?: string
}) {
  healthURL = `${options.apiUrl}/v1/health`
  credentials = options.credentials
  if (options.pageVersion !== undefined) pageVersion = options.pageVersion
}

/** The server cannot be reached; `upgrade` when it said it is upgrading. */
export function markDown(upgrade = false) {
  if (upgrade) upgrading.value = true
  if (serverDown.value) return
  serverDown.value = true
  void watchUntilBack()
}

/** It answered: whatever was away is back. */
function markUp() {
  serverDown.value = false
  upgrading.value = false
}

/** What an answer from the server says about it: called for every answer. */
export function noteAnswer(response: Response) {
  const version = response.headers.get(VERSION_HEADER) ?? undefined
  if (version) noteVersion(version)
  if (response.headers.get(UPGRADING_HEADER)) return markDown(true)
  // Any answer of its own (a 404, a 401) says the server is up; a proxy's
  // 502 has no version.
  if (!response.ok && !version) {
    return
  }

  // An answer of the API itself, not a poll's: polls may start often.
  step = 0
  markUp()
}

function noteVersion(version: string) {
  firstVersion ??= version
  // A server without BUILD_REVISION (development) names no version at all.
  if (version !== firstVersion && version !== pageVersion)
    newVersion.value = version
}

/**
 * Whether the server answers its health check soon: not reached, its proxy
 * answering for it, or saying it is upgrading are all `false`.
 */
async function healthy(): Promise<boolean> {
  try {
    const response = await fetch(healthURL, {
      cache: 'no-store',
      credentials,
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
    })
    const version = response.headers.get(VERSION_HEADER)
    if (version) noteVersion(version)
    if (response.headers.get(UPGRADING_HEADER)) upgrading.value = true
    return response.ok
  } catch {
    return false
  }
}

/** Index into PROBE_BACKOFF; back to the start when the API answers. */
let step = 0
let watching = false
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * While it is away, ask the server how it is at growing intervals until it
 * answers; then it is back, and what failed reads again (useRetry).
 */
async function watchUntilBack() {
  if (watching) return
  watching = true
  try {
    while (serverDown.value) {
      await wait(PROBE_BACKOFF[Math.min(step, PROBE_BACKOFF.length - 1)]!)
      if (!serverDown.value) break
      step++
      if (await healthy()) markUp()
    }
  } finally {
    watching = false
  }
}

let probing = false
/**
 * A request has been waiting SLOW_REQUEST: a proxy holding it while the
 * server restarts looks the same as a slow answer, so the server is asked
 * directly, once at a time.
 */
async function probe() {
  if (probing || serverDown.value) return
  probing = true
  try {
    if (!(await healthy())) markDown()
  } finally {
    probing = false
  }
}

/**
 * Watch one request from now: if it waits too long, ask the server how it
 * is. Call what it returns once the request settles.
 */
export function watchRequest(): () => void {
  const timer = setTimeout(() => {
    void probe()
  }, SLOW_REQUEST)
  return () => clearTimeout(timer)
}

/** For tests: everything as a page starts. */
export function resetConnection() {
  serverDown.value = false
  upgrading.value = false
  newVersion.value = undefined
  firstVersion = undefined
  step = 0
}
