// An account's verification as midden keeps it (`metadata.verification`),
// from either X path. Atmosphere's `convertToApiUser` (the public API runs
// the same code) reads the badge type from `verification.verified_type`
// only, though X often puts it in `legacy.verified_type`, so organisations
// and governments come out as individuals; and it writes `verified: false`
// for a response that says nothing either way. The account path reads the
// raw user instead; the public path can only drop what it cannot know. A
// badge's date is left out when not given (X does not always send
// `verification_info`). What is left out keeps the last stored value
// (`keptPaths` in `entity-schemas.ts`).

export interface Verification {
  verified: boolean
  /** Null without a badge; left out when a badge's date is not given. */
  verified_at?: string | null
  /** Left out when the source cannot tell the badge's type. */
  type?: 'individual' | 'organization' | 'government' | null
}

const TYPES: Record<string, Verification['type']> = {
  Business: 'organization',
  Government: 'government',
}

/** The user inside the wrappers a GraphQL user result may come in. */
function unwrapUser(node: any): any {
  const user = node?.result ?? node
  return user?.__typename === 'UserUnavailable' ? undefined : user
}

/**
 * The verification a raw GraphQL user states, or undefined when it says
 * nothing about it (no `is_blue_verified` and no badge type).
 */
export function rawVerification(node: any): Verification | undefined {
  const user = unwrapUser(node)
  if (!user || typeof user !== 'object') return
  const blue = user.is_blue_verified ?? user.verification?.is_blue_verified
  const kind: unknown =
    user.verification?.verified_type ?? user.legacy?.verified_type
  if (typeof blue !== 'boolean' && typeof kind !== 'string') return
  if (blue !== true && typeof kind !== 'string')
    return { verified: false, verified_at: null, type: null }
  const since = Number(user.verification_info?.verified_since_msec)
  return {
    verified: true,
    ...(Number.isFinite(since) && since > 0
      ? { verified_at: new Date(since).toISOString() }
      : {}),
    type: (typeof kind === 'string' && TYPES[kind]) || 'individual',
  }
}

/**
 * What a raw GraphQL node states about each user in it, by user id (read
 * before Atmosphere builds, and mutates, the node).
 */
export function statedVerifications(
  raw: any,
): Map<string, Verification | undefined> {
  const stated = new Map<string, Verification | undefined>()
  const seen = new WeakSet<object>()
  const collect = (node: any, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 40 || seen.has(node))
      return
    seen.add(node)
    if (node.__typename === 'User' && typeof node.rest_id === 'string')
      stated.set(node.rest_id, rawVerification(node))
    for (const value of Object.values(node)) collect(value, depth + 1)
  }
  collect(raw, 0)
  return stated
}

/**
 * Sets each user's verification in an Atmosphere-built post (and the posts
 * it quotes or reposts) to what the raw node stated. A user it says nothing
 * about loses it: unknown.
 */
export function applyVerifications(
  built: any,
  stated: Map<string, Verification | undefined>,
): void {
  for (const user of builtUsers(built))
    if (stated.has(user.id)) setVerification(user, stated.get(user.id))
}

/** Sets a built user's verification from its raw GraphQL user. */
export function verifyUserFromRaw(user: any, raw: any): void {
  setVerification(user, rawVerification(raw))
}

function setVerification(user: any, value: Verification | undefined) {
  if (value) user.verification = value
  else delete user.verification
}

/**
 * A public API user's verification, without what the API cannot know:
 * every badge whose type it does not find is an individual one there.
 */
export function publicVerification(value: any): Verification | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.verified !== 'boolean'
  )
    return
  if (!value.verified) return { verified: false, verified_at: null, type: null }
  const out: Verification = { verified: true }
  if (typeof value.verified_at === 'string') out.verified_at = value.verified_at
  if (value.type === 'organization' || value.type === 'government')
    out.type = value.type
  return out
}

/** Applies `publicVerification` to each user of a public API post. */
export function verifyPublic(post: any): void {
  for (const user of builtUsers(post)) {
    const value = publicVerification(user.verification)
    if (value) user.verification = value
    else delete user.verification
  }
}

/** The users of a built (or public API) post and of the posts inside it. */
function builtUsers(post: any): any[] {
  const users: any[] = []
  const visit = (node: any, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 3) return
    if (node.author && typeof node.author.id === 'string')
      users.push(node.author)
    visit(node.quote, depth + 1)
    visit(node.reposted_by, depth + 1)
    visit(node.repost, depth + 1)
  }
  visit(post, 0)
  return users
}
