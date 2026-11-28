import { afterEach, expect, it, vi } from 'vitest'

const BODY = {
  url: '/media/aa/bb/x?e=1',
  thumbnail_url: 'https://cdn.test/x',
  remote_url: '//elsewhere.test/x',
  items: [
    { download_url: '/media/aa/bb/y?n=y.jpg', note: '/media/not-a-link' },
  ],
}

async function load(apiUrl: string | undefined) {
  vi.resetModules()
  if (apiUrl !== undefined) vi.stubEnv('VITE_API_URL', apiUrl)
  const fetch = vi.fn(async () => Response.json(BODY))
  vi.stubGlobal('fetch', fetch)
  const api = await import('./api')
  const body = await api.call(api.client.instance.$get())
  return { api, body, fetch }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('calls the API on its own origin with the cookie, and its links point there', async () => {
  const { api, body, fetch } = await load('https://api.test/')
  const [input, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(String(input)).toBe('https://api.test/v1/instance')
  expect(init.credentials).toBe('include')
  expect(api.apiAddress()).toBe('https://api.test')
  // The server's own links, and only those, get the API's origin.
  expect(body).toEqual({
    url: 'https://api.test/media/aa/bb/x?e=1',
    thumbnail_url: 'https://cdn.test/x',
    remote_url: '//elsewhere.test/x',
    items: [
      {
        download_url: 'https://api.test/media/aa/bb/y?n=y.jpg',
        note: '/media/not-a-link',
      },
    ],
  })
})

it('calls the page’s own origin when no API address is built in', async () => {
  const { api, body, fetch } = await load(undefined)
  const [input, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(String(input)).toBe('/v1/instance')
  expect(init.credentials).toBe('same-origin')
  expect(api.apiAddress()).toBe(location.origin)
  expect(body).toEqual(BODY)
})

it('names a failed request in the app’s words, and knows when the server is away', async () => {
  vi.resetModules()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const api = await import('./api')
  async function fails() {
    try {
      await api.call(api.client.instance.$get())
    } catch (e) {
      return [api.errorText(e), api.serverDown.value]
    }
    throw new Error('answered')
  }
  const answers = async () => {
    fetch.mockResolvedValueOnce(Response.json({}))
    await api.call(api.client.instance.$get())
  }
  // The proxy in front, while the server restarts: no answer of ours.
  for (const status of [502, 503, 504]) {
    await answers()
    fetch.mockResolvedValueOnce(new Response('Bad Gateway', { status }))
    expect(await fails()).toEqual(['停机维护中', true])
  }
  // Answering again, it is back.
  await answers()
  expect(api.serverDown.value).toBe(false)
  // Our own 503 keeps its words.
  fetch.mockResolvedValueOnce(
    Response.json({ error: '采集服务暂时不可用' }, { status: 503 }),
  )
  expect(await fails()).toEqual(['采集服务暂时不可用', false])
  // No answer while online: not reached.
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(await fails()).toEqual(['无法连接服务器', true])
  // No answer while offline: this device, not the server.
  await answers()
  const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(await fails()).toEqual(['离线', false])
  onLine.mockRestore()
  // A cancelled request stays one.
  fetch.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
  await expect(api.call(api.client.instance.$get())).rejects.toMatchObject({
    name: 'AbortError',
  })
})
