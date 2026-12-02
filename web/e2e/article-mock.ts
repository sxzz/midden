import { posts } from './desktop-mock'
import {
  bandcampPost,
  embedPost,
  mockPosts,
  photo,
  post,
} from './external-mock'
import type { Article } from '@midden/shared'
import type { Page } from '@playwright/test'

// An X Article as the server keeps it: in the data of the post that
// publishes it (`x.post`'s `article`), its cover and images among the
// post's content media.

export const ARTICLE_ID = '44444444-4444-4444-8444-444444444444'
export const EMBEDDED_POST_ID = '77777777-7777-4777-8777-777777777777'
const ARTICLE_LINK = 'https://x.com/i/article/1990000000000000001'

export const article: Article = {
  id: '1990000000000000001',
  title: '在山里住了一周',
  cover: 1,
  published_at: '2026-11-20T09:00:00.000Z',
  edited_at: '2026-11-28T14:30:00.000Z',
  blocks: [
    {
      type: 'paragraph',
      text: '没有信号的时候反而写了不少东西。参考了路线指南，也问了 @mountain_log。',
      spans: [
        { start: 0, end: 7, style: 'bold' },
        { start: 19, end: 23, link: 'https://example.com/guide' },
      ],
    },
    { type: 'heading', level: 1, text: '出发前' },
    { type: 'list_item', ordered: false, text: '帐篷' },
    {
      type: 'list_item',
      ordered: false,
      text: '无人机',
      spans: [{ start: 0, end: 3, style: 'strikethrough' }],
    },
    { type: 'image', media: [2], caption: '第二天早上的山谷' },
    { type: 'heading', level: 2, text: '路线' },
    { type: 'list_item', ordered: true, text: '村口到垭口' },
    { type: 'list_item', ordered: true, text: '沿山脊到湖边' },
    { type: 'list_item', ordered: true, text: '原路下山' },
    { type: 'quote', text: '山不会因为你来过而改变。' },
    { type: 'post', id: '900' },
    {
      type: 'markdown',
      markdown: '```bash\ngpxmerge day1.gpx > trip.gpx\n```',
    },
    { type: 'divider' },
    { type: 'paragraph', text: '下次想在秋天再去，看看雪线以上的颜色。' },
  ],
}

// The post's own photo first, then the article's cover and body image.
const articleAssets = [photo('own', 0), photo('cover', 1), photo('valley', 2)]
export const articlePost = (value: Article = article) =>
  post(ARTICLE_ID, ARTICLE_LINK, { article: value }, articleAssets, [], {
    entities: [
      {
        key: 'embedded',
        type: 'x.post',
        external_id: '900',
        saved_collection_id: EMBEDDED_POST_ID,
        saved_text: '出发前看到的一条动态：带够水。',
        data: {},
      },
    ],
    relations: [{ source: 'post', target: 'embedded', type: 'embedded' }],
  })

/**
 * The desktop library with the article (and the posts with external
 * media) first in lists; `older` is the article at any earlier point.
 */
export async function mockArticles(page: Page, older?: Article) {
  await mockPosts(
    page,
    [articlePost(), embedPost, bandcampPost, ...posts.slice(1, 4)],
    () => articlePost(older),
  )
}
