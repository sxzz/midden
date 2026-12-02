import { and, eq } from 'drizzle-orm'
import { telegramPeers } from '#db/schema.ts'
import type { Database } from '#db/client.ts'
import type { PeerStore } from '#platforms/telegram/peers.ts'

/**
 * What each Telegram capture account has learned of the channels it reads,
 * kept in the database so that a restart asks Telegram nothing again. A
 * row is written only when it says something new: most captures read it.
 */
export function databasePeers(db: Database): PeerStore {
  const where = (connectionId: string, channelId: string) =>
    and(
      eq(telegramPeers.connectionId, connectionId),
      eq(telegramPeers.channelId, channelId),
    )
  const ref = (row: { channelId: string; accessHash: string } | undefined) =>
    row ? { id: row.channelId, accessHash: row.accessHash } : undefined
  return {
    get: (connectionId, channelId) =>
      ref(
        db
          .select()
          .from(telegramPeers)
          .where(where(connectionId, channelId))
          .get(),
      ),
    byUsername: (connectionId, username) =>
      ref(
        db
          .select()
          .from(telegramPeers)
          .where(
            and(
              eq(telegramPeers.connectionId, connectionId),
              eq(telegramPeers.username, username.toLowerCase()),
            ),
          )
          .get(),
      ),
    put(connectionId, peer) {
      const username = peer.username.toLowerCase()
      const kept = db
        .select()
        .from(telegramPeers)
        .where(where(connectionId, peer.id))
        .get()
      if (kept?.accessHash === peer.accessHash && kept.username === username)
        return
      db.transaction((tx) => {
        // A username moves with its channel: no other row keeps it.
        if (username)
          tx.update(telegramPeers)
            .set({ username: '' })
            .where(
              and(
                eq(telegramPeers.connectionId, connectionId),
                eq(telegramPeers.username, username),
              ),
            )
            .run()
        tx.insert(telegramPeers)
          .values({
            connectionId,
            channelId: peer.id,
            accessHash: peer.accessHash,
            username,
          })
          .onConflictDoUpdate({
            target: [telegramPeers.connectionId, telegramPeers.channelId],
            set: {
              accessHash: peer.accessHash,
              username,
              updatedAt: new Date(),
            },
          })
          .run()
      })
    },
    forget(connectionId, channelId) {
      db.delete(telegramPeers).where(where(connectionId, channelId)).run()
    },
  }
}
