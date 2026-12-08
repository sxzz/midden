import assert from 'node:assert/strict'
import { test } from 'vitest'
import { articleId, articlePost } from './article-post.ts'

// A made-up session and made-up ids.
const credential = { authToken: 'a'.repeat(40), csrfToken: 'b'.repeat(64) }
const ARTICLE = '900000000000000100'
const POST = '1860000000000000001'

const redirect = (rest_id?: string) => ({
  data: {
    article_result_by_rest_id: {
      result: {
        __typename: 'ArticleEntity',
        metadata: {
          author_results: { result: { core: { screen_name: 'fixture' } } },
          ...(rest_id ? { tweet_results: { rest_id } } : {}),
        },
      },
    },
  },
})

test('an article’s own link, on any of X’s hosts; nothing else', () => {
  for (const url of [
    `https://x.com/i/article/${ARTICLE}`,
    `https://x.com/i/article/${ARTICLE}/`,
    `https://twitter.com/i/article/${ARTICLE}?s=20`,
    `https://mobile.x.com/i/article/${ARTICLE}`,
    `  https://www.twitter.com/i/article/${ARTICLE}  `,
  ])
    assert.equal(articleId(url), ARTICLE, url)
  for (const url of [
    `https://x.com/someone/article/${POST}`,
    `https://x.com/i/status/${POST}`,
    `https://example.com/i/article/${ARTICLE}`,
    `https://x.com/i/article/${ARTICLE}/media/1`,
    'not a link',
  ])
    assert.equal(articleId(url), undefined, url)
})

test('the post that publishes an article, asked of X’s article redirect with the account', async () => {
  let asked: URL | undefined
  const post = await articlePost(
    credential,
    ARTICLE,
    AbortSignal.timeout(1000),
    async (input, init) => {
      asked = new URL(String(input))
      const headers = new Headers(init?.headers)
      assert.equal(
        headers.get('cookie'),
        `auth_token=${credential.authToken}; ct0=${credential.csrfToken}`,
      )
      return Response.json(redirect(POST))
    },
  )
  assert.equal(post, POST)
  assert.equal(asked!.origin, 'https://x.com')
  assert.match(
    asked!.pathname,
    /^\/i\/api\/graphql\/[\w-]+\/ArticleRedirectScreenQuery$/,
  )
  assert.deepEqual(JSON.parse(asked!.searchParams.get('variables')!), {
    articleEntityId: ARTICLE,
  })
  assert.ok(JSON.parse(asked!.searchParams.get('features')!))
})

test('no post named (gone, or not to be seen): none; a refusal or an outdated query fails', async () => {
  const answer =
    (body: unknown, status = 200) =>
    async () =>
      Response.json(body, { status })
  for (const body of [
    redirect(),
    redirect('not-a-number'),
    { data: { article_result_by_rest_id: { result: {} } } },
    { data: {} },
  ])
    assert.equal(
      await articlePost(
        credential,
        ARTICLE,
        AbortSignal.timeout(1000),
        answer(body),
      ),
      undefined,
    )
  await assert.rejects(() =>
    articlePost(
      credential,
      ARTICLE,
      AbortSignal.timeout(1000),
      answer({}, 404),
    ),
  )
  await assert.rejects(() =>
    articlePost(
      credential,
      'x1',
      AbortSignal.timeout(1000),
      answer(redirect(POST)),
    ),
  )
})
