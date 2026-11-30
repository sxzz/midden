export type Verification = 'individual' | 'organization' | 'government' | false

/** Missing verification is unknown in older or partial captures. */
export function profileVerification(
  metadata: unknown,
): Verification | undefined {
  if (!metadata || typeof metadata !== 'object') return
  const value = 'verification' in metadata && metadata.verification
  if (value && typeof value === 'object' && 'verified' in value) {
    if (value.verified === false) return false
    if (value.verified === true) {
      const type = 'type' in value && value.type
      if (type === 'organization' || type === 'government') return type
      return 'individual'
    }
  }
  if ('verified' in metadata && typeof metadata.verified === 'boolean')
    return metadata.verified ? 'individual' : false
  return undefined
}

export interface PhotoTags {
  position: number
  users: { username: string; id?: string; name?: string }[]
}
