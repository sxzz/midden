export type Verification = 'individual' | 'organization' | 'government' | false

export interface PhotoTags {
  position: number
  users: { username: string; id?: string; name?: string }[]
}

/**
 * Two conditions of a list's query or filter that nothing can meet
 * together, written as query-language terms (`platform:x`,
 * `-is:repost`): the list is empty, and was not read.
 */
export interface Contradiction {
  terms: [string, string]
}
