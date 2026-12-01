export type Verification = 'individual' | 'organization' | 'government' | false

/** One account tagged in a photo: its handle, and the platform's id when given. */
export interface PhotoTagUser {
  username: string
  id?: string
  name?: string
}

export interface PhotoTags {
  position: number
  users: PhotoTagUser[]
}

/**
 * Two conditions of a list's query or filter that nothing can meet
 * together, written as query-language terms (`platform:x`,
 * `-is:repost`): the list is empty, and was not read.
 */
export interface Contradiction {
  terms: [string, string]
}
