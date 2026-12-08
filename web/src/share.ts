import { shallowRef } from 'vue'
import { appHref } from './app-path'
import type { RouteLocationRaw, Router } from 'vue-router'

/**
 * The public link the page shows, or '' in the owner's app. The
 * router sets it before each navigation; links to collections stay inside
 * the share while it is set, and reads go to its public API.
 */
export const shareSlug = shallowRef('')

/** Keep `shareSlug` on the public link each navigation shows, if any. */
export function followShare(router: Router) {
  router.beforeEach((to) => {
    shareSlug.value = to.meta.public ? String(to.params.slug) : ''
  })
}

/**
 * The open share's slug as one escaped path segment, for the public API:
 * a custom slug may be in any script, and the address a visitor typed may
 * hold anything.
 */
export const slugParam = () => encodeURIComponent(shareSlug.value)

/** The address of a collection, inside the share when one is open. */
export function collectionHref(id: string) {
  const path = `/collection/${encodeURIComponent(id)}`
  return appHref(shareSlug.value ? `/s/${slugParam()}${path}` : path)
}

/** The tabs of an account's history (CollectionHistory): profile, data, follows. */
export type HistoryTab = 'profile' | 'data' | 'follows'

/** A collection's page, or one of its own pages, as a route. */
export function collectionRoute(
  id: string,
  page?: 'history' | 'history-data' | 'history-follows' | 'graph',
): RouteLocationRaw {
  const name = page ? `collection-${page}` : 'collection'
  return shareSlug.value
    ? { name: `share-${name}`, params: { slug: shareSlug.value, id } }
    : { name, params: { id } }
}

/**
 * The public address of a link, as the owner copies it: escaped, a URL any
 * chat, mail or Bot API takes as a link (browsers copy their address bar the
 * same way); it still shows readably in the browser that opens it.
 */
export function shareURL(slug: string) {
  return new URL(appHref(`/s/${encodeURIComponent(slug)}`), location.origin)
    .href
}

/** The public address of a link as people read it: the slug unescaped. */
export function shareAddress(slug: string) {
  return `${location.origin}${appHref(`/s/${slug}`)}`
}
