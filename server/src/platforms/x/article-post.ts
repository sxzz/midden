import { status } from '../rpc.ts'
import { ProviderError, readJSON } from './provider.ts'
import { hosts } from './resolve.ts'
import { accountTransport } from './session.ts'
import type { SessionCredential } from './credential.ts'

// An article's own link (`x.com/i/article/<article id>`) names no post, and
// no public source looks the article up by its id: X's web app asks its
// `ArticleRedirectScreenQuery`, signed in, for the post that publishes it.
// The query id is the one X's web app used when this was written; X
// renames it with its releases, as it does Viewer's (`session.ts`), and an
// outdated one is answered 404, which fails the lookup like any refusal.
const ARTICLE_REDIRECT =
  'https://x.com/i/api/graphql/zrSRXJmE1vj37AUmkh2oGg/ArticleRedirectScreenQuery'
const FEATURES = {
  profile_label_improvements_pcf_label_in_post_enabled: true,
  responsive_web_profile_redirect_enabled: false,
  rweb_tipjar_consumption_enabled: false,
  verified_phone_label_enabled: false,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
}
const DIGITS = /^\d{1,25}$/
const ARTICLE_PATH = /^\/i\/article\/(\d{1,25})\/?$/

/** The article id of an article's own link, on any of X's hosts. */
export function articleId(raw: string): string | undefined {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return undefined
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !hosts.includes(url.hostname)
  )
    return undefined
  return ARTICLE_PATH.exec(url.pathname)?.[1]
}

/**
 * The id of the post that publishes the article, through the account;
 * undefined when X names none (deleted, or not for this account to see).
 */
export async function articlePost(
  credential: SessionCredential,
  article: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<string | undefined> {
  if (!DIGITS.test(article))
    throw new ProviderError(status.INVALID_ARGUMENT, '文章标识无效')
  const url = new URL(ARTICLE_REDIRECT)
  url.searchParams.set(
    'variables',
    JSON.stringify({ articleEntityId: article }),
  )
  url.searchParams.set('features', JSON.stringify(FEATURES))
  const transport = accountTransport(credential, signal, {
    target: 'api',
    fetcher,
  })!
  const data = await readJSON(await transport.fetch(url))
  const id =
    data?.data?.article_result_by_rest_id?.result?.metadata?.tweet_results
      ?.rest_id
  return typeof id === 'string' && DIGITS.test(id) ? id : undefined
}
