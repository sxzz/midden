import { platformOf } from './platforms'
import { collectionHref } from './share'
import type { Collection } from './api'

/** The same person's account on another platform, as a profile links it. */
export interface LinkedAccount {
  /** Its entity type, for the platform's logo. */
  type: string
  /** 「Instagram账号」, 「Threads账号」. */
  label: string
  handle: string
  /** Its saved collection here, else its page on the platform. */
  href: string
  external: boolean
}

/**
 * A profile's `linked_account`: the Threads account an Instagram profile
 * names, or the Instagram account a Threads profile shows, as the server
 * reads it from what the platforms state. Its page here once saved, else
 * on the platform.
 */
export function linkedAccount(
  collection: Collection,
): LinkedAccount | undefined {
  const entity = collection.linked_account
  const info = entity && platformOf(entity.type)
  const username = entity?.data.username
  if (!entity || !info || typeof username !== 'string' || !username) return
  const saved = entity.saved_collection_id
  const href = saved
    ? collectionHref(saved)
    : info.profileURL({ username, external_id: entity.external_id })
  if (!href) return
  return {
    type: entity.type,
    label: `${info.name}账号`,
    handle: `@${username}`,
    href,
    external: !saved,
  }
}
