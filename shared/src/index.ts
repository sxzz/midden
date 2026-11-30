export type Verification = 'individual' | 'organization' | 'government' | false

export interface PhotoTags {
  position: number
  users: { username: string; id?: string; name?: string }[]
}
