import type { PhotoTags } from '@midden/shared'

export const photoTagsSchema = {
  type: 'array',
  items: {
    type: 'object',
    required: ['position', 'users'],
    properties: {
      position: { type: 'integer', minimum: 0 },
      users: {
        type: 'array',
        items: {
          type: 'object',
          required: ['username'],
          properties: {
            username: { type: 'string' },
            id: { type: 'string' },
            name: { type: 'string' },
          },
        },
      },
    },
  },
}

/** Only identity fields from explicit photo tags belong to the saved post. */
export function taggedUsers(
  users: unknown,
  platform: 'x' | 'instagram',
): PhotoTags['users'] {
  if (!Array.isArray(users)) return []
  const seen = new Set<string>()
  const tags: PhotoTags['users'] = []
  const handle = platform === 'x' ? /^\w{1,15}$/ : /^[\w.]{1,30}$/
  for (const user of users) {
    const username = user?.screen_name ?? user?.username
    if (typeof username !== 'string' || !handle.test(username)) continue
    const key = username.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const id = user.pk ?? user.id
    const name = user.full_name ?? user.name
    const account: PhotoTags['users'][number] = { username }
    if (typeof id === 'string' && /^\d+$/.test(id)) account.id = id
    else if (Number.isSafeInteger(id) && id > 0) account.id = String(id)
    if (typeof name === 'string' && name) account.name = name
    tags.push(account)
  }
  return tags
}
