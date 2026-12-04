// Shared by Threads tests: made-up accounts and posts in the shapes Threads
// sends them, and a fake of its web as a signed-in account sees it.
import { shortcodeFromPk } from '../instagram/resolve.ts'
import type { Node } from './entities.ts'

export const writer = {
  pk: '9001',
  id: '9001',
  username: 'fixture.writer',
  full_name: 'Fixture Writer',
  is_verified: false,
  profile_pic_url: 'https://cdn.test/v/writer-small.jpg?sig=1',
  hd_profile_pic_versions: [
    { url: 'https://cdn.test/v/writer-320.jpg?sig=1', width: 320, height: 320 },
    { url: 'https://cdn.test/v/writer-640.jpg?sig=1', width: 640, height: 640 },
  ],
  text_post_app_is_private: false,
}
export const other = {
  pk: '9002',
  id: '9002',
  username: 'other.writer',
  full_name: 'Other Writer',
  profile_pic_url: 'https://cdn.test/v/other.jpg',
}

export const code = (id: string) => shortcodeFromPk(id)

/** A text post by `user`, posted `taken_at` seconds into the epoch. */
export function post(id: string, extra: Node = {}, user: Node = writer): Node {
  const { text_post_app_info: info, ...rest } = extra
  return {
    pk: id,
    id: `${id}_${user.pk}`,
    code: code(id),
    user,
    taken_at: 1780000000 + Number(id.slice(-3)),
    caption: { text: `Post ${id}` },
    like_count: 7,
    image_versions2: { candidates: [] },
    text_post_app_info: {
      direct_reply_count: 2,
      repost_count: 1,
      quote_count: 0,
      share_info: { quoted_post: null, reposted_post: null },
      pinned_post_info: { is_pinned_to_profile: false },
      ...info,
    },
    ...rest,
  }
}

export const image = (name: string, width = 1080, height = 1350) => ({
  image_versions2: {
    candidates: [
      {
        url: `https://cdn.test/m/${name}-small.jpg?sig=1`,
        width: 320,
        height: 400,
      },
      { url: `https://cdn.test/m/${name}.jpg?sig=1`, width, height },
    ],
  },
  original_width: width,
  original_height: height,
})

export const video = (name: string) => ({
  ...image(`${name}-cover`, 720, 1280),
  media_type: 2,
  video_versions: [
    { url: `https://cdn.test/m/${name}.mp4?sig=1`, width: 720, height: 1280 },
    {
      url: `https://cdn.test/m/${name}-low.mp4?sig=1`,
      width: 360,
      height: 640,
    },
  ],
})

const connection = (nodes: Node[]) => ({
  edges: nodes.map((node) => ({ node })),
})

/**
 * A post's page as Threads serves it logged out: the results of the
 * queries it ran, embedded in a `data-sjs` script.
 */
export function postPageHtml(
  target: Node,
  above: Node[] = [],
  continuation: Node[] = [],
): string {
  const queries: [string, Node][] = [
    ['BarcelonaPostPageTargetQuery', { media: target }],
    [
      'BarcelonaPostPageUpwardQuery',
      {
        media: {
          text_post_app_info: {
            containing_thread: { posts: connection(above) },
          },
        },
      },
    ],
    [
      'BarcelonaPostPageDownwardQuery',
      {
        media: {
          text_post_app_info: {
            self_thread: { posts: connection(continuation) },
          },
        },
      },
    ],
  ]
  const require = queries.map(([name, data]) => [
    'RelayPrefetchedStreamCache',
    'next',
    [],
    [
      `adp_${name}RelayPreloader_fixture0`,
      { __bbox: { complete: true, result: { data } } },
    ],
  ])
  return `<!doctype html><html><head>
<script type="application/json" data-content-len="10" data-sjs>{"require":[["ScheduledServerJS","handle",null,[{"__bbox":{"require":${JSON.stringify(require)}}}]]]}</script>
<script type="application/json" data-sjs>not data</script>
</head><body></body></html>`
}

/** A profile in the logged-out web answer's shape. */
export function profile(extra: Node = {}): Node {
  return {
    ...writer,
    biography: 'Writes @other.writer',
    text_app_biography: {
      text_fragments: {
        fragments: [
          { fragment_type: 'plaintext', plaintext: 'Writes ' },
          {
            fragment_type: 'mention',
            plaintext: '@other.writer',
            mention_fragment: { mentioned_user: other },
          },
        ],
      },
    },
    follower_count: 120,
    bio_links: [{ url: 'https://example.test/' }],
    show_text_post_app_badge: true,
    ...extra,
  }
}

export interface WebFixture {
  /** Post pages by shortcode, or the redirect a shortcode gets. */
  posts?: Record<string, string | { location: string }>
  /** Users by handle (`BarcelonaUsernameHovercardImplDirectQuery`). */
  handles?: Record<string, Node | null>
  /** Profiles by id (`BarcelonaProfilePageDirectQuery`). */
  profiles?: Record<string, Node | null>
  /** The user a profile page embeds, by handle. */
  pages?: Record<string, Node>
  /** Timeline pages by `after` cursor ('' first): rows of posts. */
  timelines?: Record<string, { rows: Node[][]; next?: string }>
  /** Answer this status to every GraphQL query. */
  queryStatus?: number
  /** Answer every request for these paths with this. */
  answers?: Record<string, () => Response>
  /**
   * Whether the home page is signed in for a request with a `sessionid`
   * (default yes); never for one without.
   */
  signedIn?: boolean
}

/** What threads.com answered visitors it refused (2026-12). */
export const requireLogin = (status = 401) =>
  Response.json(
    {
      message: 'Please wait a few minutes before you try again.',
      require_login: true,
      igweb_rollout: true,
      status: 'fail',
    },
    { status },
  )

export interface Seen {
  url: string
  method: string
  name?: string
  variables?: Node
  /** A query's form. */
  form?: URLSearchParams
  headers: Headers
}

/** The web: home page, post pages, GraphQL queries. */
export function webFixture(
  fixture: WebFixture,
  seen: Seen[] = [],
): typeof fetch {
  return served((input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const method = init?.method ?? 'GET'
    assert(url.origin === 'https://www.threads.com', `unexpected ${url.href}`)
    const fixed = fixture.answers?.[url.pathname]
    if (fixed) {
      seen.push({ url: url.href, method, headers })
      return fixed()
    }
    if (method === 'POST' && url.pathname === '/graphql/query') {
      const body = new URLSearchParams(String(init?.body))
      const name = body.get('fb_api_req_friendly_name') ?? ''
      const variables = JSON.parse(body.get('variables') ?? '{}')
      seen.push({
        url: url.href,
        method,
        name,
        variables,
        form: body,
        headers,
      })
      // How it answered a signed-in query naming itself (2026-12).
      if (headers.has('x-fb-friendly-name'))
        return new Response(
          'for (;;);{"error":1357054,"errorSummary":"Your Request Couldn\'t be Processed"}',
          { headers: { 'content-type': 'application/x-javascript' } },
        )
      if (fixture.queryStatus)
        return new Response('', {
          status: fixture.queryStatus,
          headers: { 'retry-after': '120' },
        })
      if (name === 'BarcelonaUsernameHovercardImplDirectQuery')
        return Response.json({
          data: { user: fixture.handles?.[variables.username] ?? null },
        })
      if (name === 'BarcelonaProfilePageDirectQuery')
        return Response.json({
          data: { user: fixture.profiles?.[variables.userID] ?? null },
        })
      if (name === 'BarcelonaProfileThreadsTabRefetchableDirectQuery') {
        const page = fixture.timelines?.[variables.after ?? '']
        if (!page)
          return new Response('<html>outdated</html>', {
            headers: { 'content-type': 'text/html' },
          })
        return Response.json({
          data: {
            mediaData: {
              edges: page.rows.map((row) => ({
                node: { thread_items: row.map((p) => ({ post: p })) },
              })),
              page_info: {
                has_next_page: !!page.next,
                end_cursor: page.next ?? null,
              },
            },
          },
        })
      }
      return new Response('unknown query', { status: 400 })
    }
    seen.push({ url: url.href, method, headers })
    if (url.pathname === '/') {
      // Signed in, the page names no Threads id: `NON_FACEBOOK_USER_ID` is
      // of another scope (made up here), the others are '0' (2026-12).
      const signedIn =
        /(?:^|; )sessionid=/.test(headers.get('cookie') ?? '') &&
        fixture.signedIn !== false
      const user = signedIn
        ? '"NON_FACEBOOK_USER_ID":"17840000000009100","IS_THREADS_USER":1'
        : '"NON_FACEBOOK_USER_ID":"0","IS_THREADS_USER":0'
      return new Response(
        `<script>["LSD",[],{"token":"fixture-lsd"},323]</script><script>["DTSGInitialData",[],{"token":"fixture-dtsg"},258]</script><script>["CurrentUserInitialData",[],{"ACCOUNT_ID":"0","USER_ID":"0","NAME":"",${user}},270]</script>`,
        {
          headers: [
            ['content-type', 'text/html'],
            ['set-cookie', 'csrftoken=fixture-csrf; Path=/; Secure'],
            ['set-cookie', 'mid=fixture-mid; Path=/'],
          ],
        },
      )
    }
    const short = url.pathname.match(/^\/t\/([\w-]+)$/)
    if (short) {
      const answer = fixture.posts?.[short[1]!]
      if (answer === undefined) return new Response('', { status: 404 })
      const location =
        typeof answer === 'string'
          ? `/@${writer.username}/post/${short[1]}`
          : answer.location
      return new Response(null, { status: 302, headers: { location } })
    }
    const handle = url.pathname.match(/^\/@([\w.]+)$/)?.[1]
    const user = handle && fixture.pages?.[handle]
    if (user)
      return new Response(
        `<script type="application/json" data-sjs>${JSON.stringify([
          'RelayPrefetchedStreamCache',
          'next',
          [],
          [
            'adp_BarcelonaProfilePageDirectQueryRelayPreloader_1',
            { __bbox: { result: { data: { user } } } },
          ],
        ])}</script>`,
        { headers: { 'content-type': 'text/html' } },
      )
    const page = url.pathname.match(/^\/@[\w.]+\/post\/([\w-]+)$/)
    const html = page && fixture.posts?.[page[1]!]
    if (typeof html === 'string')
      return new Response(html, { headers: { 'content-type': 'text/html' } })
    return new Response('', { status: 404 })
  })
}

/** A fetch answering from `route`, later, as a server does. */
const served =
  (
    route: (input: string | URL | Request, init?: RequestInit) => Response,
  ): typeof fetch =>
  (input, init) =>
    Promise.resolve().then(() => route(input, init))

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** The fixture reader's threads.com login, as `credential.ts` keeps it. */
export const credential = {
  sessionid: '9100%3Afixture%3Atoken',
  csrftoken: 'fixture-csrf',
  ds_user_id: '9100',
}
