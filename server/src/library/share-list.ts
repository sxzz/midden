import { collectionsById } from './read.ts'
import { listShares, type Share } from './shares.ts'
import type { Types } from '#query/compile.ts'
import type { CollectionView, Reader } from './views.ts'

/** A public link as its owner's list shows it: what it shares, by name. */
export interface ListedShare extends Share {
  /** A folder, or the shared collection's kind. */
  kind: 'folder' | 'account' | 'post'
  /** The folder's name, the account's name and `@username`, or the post's author and first line. */
  title: string
}

const TITLE = 80

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const cut = (value: string) =>
  [...value].length > TITLE
    ? `${[...value].slice(0, TITLE - 1).join('')}…`
    : value

function rootData(view: CollectionView): Record<string, unknown> | undefined {
  const graph = view.graph
  const root = graph?.entities.find((e) => e.key === graph.root)
  return root?.type.endsWith('.profile')
    ? ((root.data ?? {}) as Record<string, unknown>)
    : undefined
}

/** The name of the account a post is authored by, from its graph. */
function authorName(view: CollectionView | undefined): string {
  const graph = view?.graph
  const by = graph?.relations.find(
    (r) => r.source === graph.root && r.type === 'authored_by',
  )
  const entity = by && graph!.entities.find((e) => e.key === by.target)
  return text((entity?.data as Record<string, unknown> | undefined)?.name)
}

/** How a shared collection reads in the list: an account or a post. */
function collectionTitle(view: CollectionView | undefined): {
  kind: 'account' | 'post'
  title: string
} {
  const profile = view && rootData(view)
  if (profile) {
    const name = text(profile.name) || text(view.author_name)
    const username = text(profile.username)
    const who = [name, username && `@${username}`].filter(Boolean).join(' ')
    return { kind: 'account', title: cut(who || '账号') }
  }
  const author = text(view?.author_name) || authorName(view)
  const line =
    view?.text
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? ''
  const title = author && line ? `${author}：${line}` : author || line || '动态'
  return { kind: 'post', title: cut(title) }
}

/**
 * Live links with what each shares named, for the owner's list (Settings
 * → 公开链接) and the share sheet: one read of the shared collections'
 * head revisions for them all.
 */
export function listTitledShares(
  r: Reader,
  collection?: string,
  types?: Types,
): ListedShare[] {
  const shares = listShares(r.db, collection, types)
  const views = collectionsById(
    r,
    shares.filter((s) => s.target === 'collection').map((s) => s.target_id),
  )
  return shares.map((share) =>
    share.target === 'folder'
      ? { ...share, kind: 'folder', title: share.name ?? '' }
      : { ...share, ...collectionTitle(views.get(share.target_id)) },
  )
}
