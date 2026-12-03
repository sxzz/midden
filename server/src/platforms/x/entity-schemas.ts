import { Buffer } from 'node:buffer'
import { photoTagsSchema } from '../photo-tags.ts'
export const entitySchemas = {
  'x.post': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['text'],
    properties: {
      text: {
        type: 'string',
      },
      photo_tags: photoTagsSchema,
      // A player card's media hosted elsewhere (`./external.ts`); its
      // thumbnail is the post's resource with purpose `external`.
      external_media: {
        type: 'object',
        required: ['url'],
        properties: {
          url: { type: 'string' },
          width: { type: 'integer', minimum: 1 },
          height: { type: 'integer', minimum: 1 },
        },
        additionalProperties: false,
      },
      // `Poll` in @midden/shared; its votes are the counts below.
      poll: {
        type: 'object',
        required: ['choices'],
        properties: {
          choices: {
            type: 'array',
            minItems: 2,
            maxItems: 4,
            items: {
              type: 'object',
              required: ['label'],
              properties: { label: { type: 'string' } },
              additionalProperties: false,
            },
          },
          ends_at: { type: 'string', format: 'date-time' },
        },
        additionalProperties: false,
      },
      poll_votes_1: { type: 'integer', minimum: 0 },
      poll_votes_2: { type: 'integer', minimum: 0 },
      poll_votes_3: { type: 'integer', minimum: 0 },
      poll_votes_4: { type: 'integer', minimum: 0 },
      poll_final: { type: 'boolean' },
      replies: { type: 'integer', minimum: 0 },
      reposts: { type: 'integer', minimum: 0 },
      likes: { type: 'integer', minimum: 0 },
      bookmarks: { type: 'integer', minimum: 0 },
      quotes: { type: 'integer', minimum: 0 },
      views: { type: 'integer', minimum: 0 },
      published_at: {
        type: 'string',
        format: 'date-time',
      },
      edited_at: {
        type: 'string',
        format: 'date-time',
      },
      edited_at_source: {
        type: 'string',
      },
      edit_ids: {
        type: 'array',
        items: {
          type: 'string',
        },
      },
      // The article the post publishes: `Article` in @midden/shared.
      article: {
        type: 'object',
        required: ['id', 'title', 'blocks'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          cover: { type: 'integer', minimum: 0 },
          published_at: { type: 'string', format: 'date-time' },
          edited_at: { type: 'string', format: 'date-time' },
          blocks: { type: 'array', items: { type: 'object' } },
        },
      },
    },
    additionalProperties: false,
  },
  'x.profile': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['username', 'name', 'metadata'],
    properties: {
      username: {
        type: 'string',
      },
      name: {
        type: 'string',
      },
      avatar_url: {
        type: 'string',
      },
      metadata: {
        type: 'object',
      },
    },
    additionalProperties: false,
  },
}
// Counts are observations, not content: the core keeps them with each capture
// and leaves them out of versions.
const metricPaths: Record<string, string[]> = {
  // A poll's votes are flat, by the choice's position: a pointer cannot
  // index the choices' array.
  'x.post': [
    '/replies',
    '/reposts',
    '/likes',
    '/bookmarks',
    '/quotes',
    '/views',
    '/poll_votes_1',
    '/poll_votes_2',
    '/poll_votes_3',
    '/poll_votes_4',
    '/poll_final',
  ],
  'x.profile': [
    '/metadata/followers',
    '/metadata/following',
    '/metadata/statuses',
    '/metadata/media_count',
    '/metadata/likes',
  ],
}
// The public API answers alike requests differently here, and the app shows
// neither: a bio's mention facets come and go while its text stays the same,
// and about_account comes from a second, optional lookup that is left out
// when it fails.
const volatilePaths: Record<string, string[]> = {
  'x.profile': ['/metadata/raw_description/facets', '/metadata/about_account'],
}
// X says nothing about an account's verification in some responses (no
// `is_blue_verified`), or about a badge's date (no `verification_info`), and
// the public API marks every badge it cannot type as an individual one:
// unknown, not a change (`verification.ts`).
const keptPaths: Record<string, string[]> = {
  'x.profile': [
    '/metadata/verification',
    '/metadata/verification/type',
    '/metadata/verification/verified_at',
  ],
}
export const entityTypes = Object.entries(entitySchemas).map(
  ([name, schema]) => ({
    name,
    jsonSchema: Buffer.from(JSON.stringify(schema)),
    metricPaths: metricPaths[name] ?? [],
    volatilePaths: volatilePaths[name] ?? [],
    keptPaths: keptPaths[name] ?? [],
  }),
)
