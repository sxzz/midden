import { host } from './host'
import { inMiniApp } from './navigation'
import { isPostEntity } from './relations'
import type { Asset, Collection } from './api'
import type { ExternalMedia } from '@midden/shared'

// A post's media hosted elsewhere (a YouTube, Bilibili or Bandcamp player
// card, `ExternalMedia`): shown as its saved thumbnail and the source's
// name, and opened on the source's own site. No player is embedded, so no
// page of ours loads another site's scripts.

export interface ExternalEmbed {
  /** Where a click leads: the source's page for it, else the embed itself. */
  href: string
  /** The site, as it names itself (`YouTube`), else its host. */
  source: string
  /** The thumbnail saved with the post (purpose `external`). */
  thumbnail?: Asset
}

const SOURCES: [host: RegExp, name: string][] = [
  [/(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be)$/, 'YouTube'],
  [/(?:^|\.)bilibili\.com$/, 'Bilibili'],
  [/(?:^|\.)bandcamp\.com$/, 'Bandcamp'],
  [/(?:^|\.)spotify\.com$/, 'Spotify'],
  [/(?:^|\.)soundcloud\.com$/, 'SoundCloud'],
  [/(?:^|\.)vimeo\.com$/, 'Vimeo'],
  [/(?:^|\.)twitch\.tv$/, 'Twitch'],
]
const WWW = /^www\./
const YOUTUBE_EMBED = /^\/embed\/([\w-]{6,})/
const BILIBILI_BV = /^BV\w{10}$/
const DIGITS = /^\d+$/

/** The site an address belongs to, by name. */
export function sourceName(url: URL): string {
  const hostname = url.hostname.toLowerCase()
  return (
    SOURCES.find(([pattern]) => pattern.test(hostname))?.[1] ??
    hostname.replace(WWW, '')
  )
}

/**
 * The source's own page for an embed: a YouTube video's watch page, a
 * Bilibili video's page. Other embeds open as they are.
 */
export function externalPage(url: URL): string {
  const name = sourceName(url)
  if (name === 'YouTube') {
    const id = YOUTUBE_EMBED.exec(url.pathname)?.[1]
    if (id) {
      const page = new URL('https://www.youtube.com/watch')
      page.searchParams.set('v', id)
      const start = url.searchParams.get('start')
      if (start && DIGITS.test(start)) page.searchParams.set('t', `${start}s`)
      return page.href
    }
  }
  if (name === 'Bilibili' && url.hostname.startsWith('player.')) {
    const bvid = url.searchParams.get('bvid')
    if (bvid && BILIBILI_BV.test(bvid))
      return `https://www.bilibili.com/video/${bvid}/`
    const aid = url.searchParams.get('aid')
    if (aid && DIGITS.test(aid))
      return `https://www.bilibili.com/video/av${aid}/`
  }
  return url.href
}

function webURL(value: unknown): URL | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url
      : undefined
  } catch {}
}

/** The external media of a collection's root post, if it has any. */
export function externalEmbed(
  collection: Collection,
): ExternalEmbed | undefined {
  const graph = collection.graph
  const root = graph?.entities.find((entity) => entity.key === graph.root)
  if (!isPostEntity(root)) return
  const media = root.data.external_media as unknown as ExternalMedia | undefined
  const url = webURL(media?.url)
  if (!url) return
  const thumbnail = root.assets?.find(
    (asset) => asset.purpose === 'external' && asset.state === 'ready',
  )
  return {
    href: externalPage(url),
    source: sourceName(url),
    ...(thumbnail ? { thumbnail } : {}),
  }
}

/**
 * Open another site's address from a link's click: the browser's new tab
 * (the link's own `target`), or in the Mini App, Telegram's `openLink`,
 * which leaves the Mini App for the device's browser.
 */
export function openOutside(event: MouseEvent, href: string) {
  const telegram = host()
  if (!inMiniApp() || !telegram?.openLink) return
  event.preventDefault()
  telegram.openLink(href)
}
