import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { newId } from '#db/id.ts'
import { passkeys, users } from '#db/schema.ts'
import type { Database } from '#db/client.ts'

/** A user who is not the admin, made straight in the database; their id. */
export function addUser(db: Database, name = '朋友'): string {
  const id = newId()
  db.insert(users)
    .values({
      id,
      name,
      role: 'user',
      webauthnId: randomBytes(32).toString('base64url'),
    })
    .run()
  return id
}

/**
 * A passkey of `user`'s, made straight in the database: a row that counts
 * as a login method, with a key nothing signs for. Its id.
 */
export function addPasskey(
  db: Database,
  user: string,
  rpId = 'midden.test',
): string {
  const id = newId()
  db.insert(passkeys)
    .values({
      id,
      credentialId: randomBytes(16).toString('base64url'),
      userId: user,
      rpId,
      name: 'Test',
      publicKey: Buffer.from(randomBytes(32)),
    })
    .run()
  return id
}
