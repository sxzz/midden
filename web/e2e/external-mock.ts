import { mockDesktop } from './desktop-mock'
import type { ExternalMedia } from '@midden/shared'
import type { Page } from '@playwright/test'

// Posts shaped as the server keeps them, for what a post carries besides
// its text and media: here a player card's external media
// (`external_media`, its thumbnail an asset of purpose `external` on the
// post); article-mock.ts adds an X Article.

export const EMBED_ID = '55555555-5555-4555-8555-555555555555'
export const BANDCAMP_ID = '66666666-6666-4666-8666-666666666666'

export const photo = (id: string, position: number, extra = {}) => ({
  id,
  position,
  url: `/v1/assets/${id}?inline=1`,
  state: 'ready',
  kind: 'image',
  mime: 'image/svg+xml',
  size: 1000,
  sensitive: false,
  width: 1200,
  height: 800,
  ...extra,
})

const author = {
  key: 'author',
  type: 'x.profile',
  external_id: '7',
  data: { name: '山野记录', username: 'mountain_log' },
}

export function post(
  id: string,
  text: string,
  data: Record<string, unknown>,
  assets: ReturnType<typeof photo>[],
  rootAssets: ReturnType<typeof photo>[] = [],
  extra: { entities?: unknown[]; relations?: unknown[] } = {},
) {
  return {
    id,
    url: `https://x.com/mountain_log/status/${id.slice(0, 4)}`,
    external_id: id.slice(0, 4),
    provider_id: 'x',
    revision_id: `r-${id}`,
    text,
    text_kind: 'plain',
    adapter_version: '1',
    warnings: [],
    author_name: '山野记录',
    saved_at: '2026-11-26T10:00:00Z',
    observed_at: '2026-11-26T10:00:00Z',
    created_at: '2026-11-26T10:00:00Z',
    published_at: '2026-11-26T08:00:00Z',
    assets,
    graph: {
      root: 'post',
      entities: [
        {
          key: 'post',
          type: 'x.post',
          external_id: id.slice(0, 4),
          data: { text, ...data },
          assets: rootAssets,
        },
        author,
        ...(extra.entities ?? []),
      ],
      relations: [
        { source: 'post', target: 'author', type: 'authored_by' },
        ...(extra.relations ?? []),
      ],
    },
  }
}

const youtube: ExternalMedia = {
  url: 'https://www.youtube.com/embed/abcdefghijk',
  width: 1280,
  height: 720,
}
const thumbnail = photo('yt', 1, {
  purpose: 'external',
  width: 1280,
  height: 720,
})
export const embedPost = post(
  EMBED_ID,
  '新曲的现场版。',
  { external_media: youtube },
  [],
  [thumbnail],
)
// No thumbnail: a placeholder.
export const bandcampPost = post(
  BANDCAMP_ID,
  '整张专辑',
  {
    external_media: {
      url: 'https://bandcamp.com/EmbeddedPlayer/v=2/album=1/size=large/',
    } satisfies ExternalMedia,
  },
  [],
)

/**
 * The desktop library with `items` first in lists, each readable by its
 * id; `point` answers for any point of a history.
 */
export async function mockPosts(
  page: Page,
  items: { id: string }[],
  point?: () => unknown,
) {
  await mockDesktop(page)
  await page.route(
    (url) => url.pathname.endsWith('/collections'),
    (r) => r.fulfill({ json: { items } }),
  )
  for (const item of items)
    await page.route(
      (url) => url.pathname.endsWith(`/collections/${item.id}`),
      (r) => r.fulfill({ json: item }),
    )
  if (point)
    await page.route(
      (url) => url.pathname.includes('/history/'),
      (r) => r.fulfill({ json: point() }),
    )
}
