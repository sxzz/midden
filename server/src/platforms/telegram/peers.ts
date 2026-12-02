import type { ChannelRef } from './api.ts'

/**
 * The channels each account knows: a channel is asked for by its id and a
 * hash that is the account's own, and finding that hash by username is
 * among the most tightly limited calls Telegram has (`resolveUsername`),
 * so what an account learned is kept across restarts
 * (`#accounts/telegram-peers.ts`).
 */
export interface PeerStore {
  get: (connectionId: string, channelId: string) => ChannelRef | undefined
  byUsername: (connectionId: string, username: string) => ChannelRef | undefined
  put: (connectionId: string, peer: ChannelRef & { username: string }) => void
  /** The channel is not the account's to read any more, or was renamed. */
  forget: (connectionId: string, channelId: string) => void
}

/** Kept in memory only: for tests, and a process without a database. */
export function memoryPeers(): PeerStore {
  const peers = new Map<string, ChannelRef & { username: string }>()
  const key = (connectionId: string, id: string) => `${connectionId}\0${id}`
  return {
    get: (connectionId, id) => peers.get(key(connectionId, id)),
    byUsername: (connectionId, username) =>
      [...peers].find(
        ([k, peer]) =>
          k.startsWith(`${connectionId}\0`) &&
          peer.username === username.toLowerCase(),
      )?.[1],
    put(connectionId, peer) {
      peers.set(key(connectionId, peer.id), {
        ...peer,
        username: peer.username.toLowerCase(),
      })
    },
    forget(connectionId, id) {
      peers.delete(key(connectionId, id))
    },
  }
}
