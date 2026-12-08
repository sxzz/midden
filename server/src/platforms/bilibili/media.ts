import { status } from '../rpc.ts'
import { ProviderError } from './errors.ts'
import type { MediaRequest, OpenedMedia, PlatformMedia } from '../platform.ts'
import type { BilibiliClient } from './client.ts'

/*
 * A part's video, named by the address `entities.ts` gives it and opened
 * here: `playurl` for the player of browsers without DASH (`html5`), one
 * progressive MP4 with its index first, 720P at most for visitors. Its
 * address expires in about two hours, so it is asked for each time and
 * never kept.
 */

const NAMED =
  /^https:\/\/www\.bilibili\.com\/video\/(BV1[1-9A-HJ-NP-Za-km-z]{9})\/\?p=\d{1,5}&cid=(\d{1,20})$/
/** Bilibili's video CDNs; nothing else `playurl` names is requested. */
const CDN = /(?:^|\.)(?:bilivideo\.com|bilivideo\.cn|akamaized\.net)$/
/** 720P, the most `html5` gives visitors. */
const QUALITY = 80

export function bilibiliMedia(client: BilibiliClient): PlatformMedia {
  return {
    public: true,
    handles: (url) => NAMED.test(url),
    open: (req, signal) => open(client, req, signal),
  }
}

async function open(
  client: BilibiliClient,
  req: MediaRequest,
  signal: AbortSignal,
): Promise<OpenedMedia> {
  const match = NAMED.exec(req.url)
  if (!match) throw new ProviderError(status.INVALID_ARGUMENT, '媒体地址无效')
  const [, bvid, cid] = match
  const { data } = await client.get(
    'x/player/wbi/playurl',
    {
      bvid: bvid!,
      cid: cid!,
      qn: QUALITY,
      fnval: 1,
      platform: 'html5',
      high_quality: 1,
    },
    signal,
  )
  const file = Array.isArray(data?.durl) ? data.durl[0] : undefined
  const size = Number(file?.size)
  const addresses = [file?.url, ...(file?.backup_url ?? [])].filter(
    (url): url is string =>
      typeof url === 'string' &&
      URL.canParse(url) &&
      new URL(url).protocol === 'https:' &&
      CDN.test(new URL(url).hostname),
  )
  if (!addresses.length || !Number.isSafeInteger(size) || size <= 0)
    throw new ProviderError(status.UNAVAILABLE, '视频暂时无法下载')
  return {
    size,
    mime: 'video/mp4',
    body: download(client, addresses, size, signal),
  }
}

/**
 * The file, from the first address that serves it. Its CDN refuses a
 * request without a range, and some of its hosts an open one: the whole
 * file is asked for as a closed range.
 */
async function* download(
  client: BilibiliClient,
  addresses: string[],
  size: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  let response: Response | undefined
  for (const url of addresses) {
    response = await client.cdn(url, {
      headers: { range: `bytes=0-${size - 1}` },
      signal,
    })
    if (response.ok) break
    await response.body?.cancel()
  }
  // Not that the video is gone: an address that expired says 403 or 404.
  if (!response?.ok || !response.body)
    throw new ProviderError(status.UNAVAILABLE, '视频暂时无法下载')
  yield* response.body
}
