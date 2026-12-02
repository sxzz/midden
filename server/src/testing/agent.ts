// A small archive and the agent API over it, for the agent API's tests:
// two accounts on the fake platform and a few posts, captured through the
// real pipeline, read in place (`inlineReads`) unless a test says otherwise.
import { Buffer } from 'node:buffer'
import { createAgentApi } from '#agent/app.ts'
import { inlineReads, typeCatalog, type Reads } from '#agent/runner.ts'
import { createToken, type Permission } from '#tokens/tokens.ts'
import { TokenUsage } from '#tokens/usage.ts'
import { adminId } from '#users/users.ts'
import { fakeProfile } from './fake-platform.ts'
import { capture, entity, graph, image, libraryContext } from './library.ts'
import type { AccountsContext } from '#accounts/accounts.ts'
import type { Gate, ViewerGates } from '#agent/gate.ts'
import type { ReadBase } from '#agent/query.ts'
import type { FetchResponse } from '#platforms/protocol.ts'
import type { Article, Poll } from '@midden/shared'

export const post = (id: string) => `https://fake.test/p/${id}`
export const profile = (id: string) => `https://fake.test/u/${id}`

export const ACCOUNTS: Record<string, Record<string, unknown>> = {
  '7': {
    username: 'alice',
    name: 'Alice',
    metadata: {
      description: 'Alice draws cats.',
      followers: 120,
      following: 5,
    },
  },
  '8': {
    username: 'bob',
    name: 'Bob',
    metadata: { description: 'Bob walks dogs.', followers: 30, following: 50 },
  },
}

/** A post by account `author`, maybe quoting another post. */
function postOf(
  id: string,
  author: string,
  text: string,
  extra: { likes?: number; quotes?: string } = {},
): Partial<FetchResponse> {
  return {
    text,
    graph: graph(
      [
        entity('root', 'fake.post', id, {
          text,
          ...(extra.likes === undefined ? {} : { likes: extra.likes }),
        }),
        entity('author', 'fake.profile', author, ACCOUNTS[author]),
        ...(extra.quotes
          ? [entity('quoted', 'fake.post', extra.quotes, { text: '' })]
          : []),
      ],
      ['root', 'authored_by', 'author'],
      ...(extra.quotes
        ? [['root', 'quoted', 'quoted'] as [string, string, string]]
        : []),
    ),
  }
}

/** A long post with a photo: compact views cut the one and count the other. */
export const LONG_TEXT = `Walking notes: ${'the dog and I went around the park again. '.repeat(10)}`

const ROUTES: Record<string, () => Partial<FetchResponse>> = {
  '7': () => fakeProfile('7', ACCOUNTS['7']),
  '8': () => fakeProfile('8', ACCOUNTS['8']),
  p1: () => postOf('p1', '7', 'A cat on the mat', { likes: 3 }),
  p2: () => postOf('p2', '7', 'Look at this 猫猫', { quotes: 'p1' }),
  p3: () => postOf('p3', '8', 'A dog day', { likes: 9 }),
  p4: () => {
    const response = postOf('p4', '8', LONG_TEXT)
    response.resources = [image('walk.jpg', { altText: 'a dog in a park' })]
    response.graph!.entities[0]!.resourceIndices = [0]
    return response
  },
  // Captured only by the tests that read it (`ARTICLE`).
  p5: () => {
    const response = postOf('p5', '7', 'https://fake.test/a/50')
    response.resources = [image('cover.jpg'), image('figure.jpg')]
    const root = response.graph!.entities[0]!
    root.resourceIndices = [0, 1]
    root.dataJson = Buffer.from(
      JSON.stringify({ text: response.text, article: ARTICLE }),
    )
    return response
  },
  // Captured only by the tests that read it (`POLL`).
  p6: () => {
    const response = postOf('p6', '8', 'Cats or dogs?')
    response.graph!.entities[0]!.dataJson = Buffer.from(
      JSON.stringify({
        text: response.text,
        poll: POLL,
        poll_votes_1: 7,
        poll_votes_2: 3,
        poll_final: true,
      }),
    )
    return response
  },
  // A poll as Telegram's: its own question, the voters but no votes (the
  // account has not voted), a quiz. Captured only by the test reading it.
  p7: () => {
    const response = postOf('p7', '8', '')
    response.graph!.entities[0]!.dataJson = Buffer.from(
      JSON.stringify({
        text: response.text,
        poll: {
          question: 'Which tide?',
          choices: [{ label: 'Spring', correct: true }, { label: 'Neap' }],
          quiz: true,
        },
        poll_voters: 12,
        poll_final: false,
      }),
    )
    return response
  },
}

/** The poll of post `p6`, two choices of the same label. */
export const POLL: Poll = {
  choices: [{ label: 'Cats' }, { label: 'Cats' }],
  ends_at: '2026-01-02T00:00:00.000Z',
}

/** The article post `p5` publishes. */
export const ARTICLE: Article = {
  id: '50',
  title: 'How to draw a cat',
  cover: 0,
  published_at: '2026-01-02T00:00:00.000Z',
  blocks: [
    {
      type: 'paragraph',
      text: 'Start with a circle.',
      spans: [{ start: 11, end: 17, style: 'bold' }],
    },
    { type: 'image', media: [1], caption: 'The circle' },
  ],
}

export interface AgentFixture {
  ctx: AccountsContext
  reader: ReadBase
  usage: TokenUsage
  ids: Record<string, string>
  app: ReturnType<typeof createAgentApi>
  /** A token's secret. */
  token: (permission?: Permission, expiresAt?: Date | null) => string
  call: (
    path: string,
    init?: { token?: string; method?: string; body?: unknown },
  ) => Promise<{ status: number; json: any; headers: Headers }>
}

export async function agentFixture(
  options: {
    reads?: (reader: ReadBase) => Reads
    gate?: Gate
    viewerGates?: ViewerGates
  } = {},
): Promise<AgentFixture> {
  const { ctx } = libraryContext((req) => {
    const route = ROUTES[req.externalId]
    if (!route) throw new Error(`no route for ${req.externalId}`)
    return route()
  })
  const ids: Record<string, string> = {}
  for (const id of ['7', '8'])
    ids[id] = (await capture(ctx, profile(id))).collectionId
  for (const id of ['p1', 'p2', 'p3', 'p4'])
    ids[id] = (await capture(ctx, post(id))).collectionId
  const reader: ReadBase = {
    db: ctx.db,
    blobs: ctx.blobs,
    types: typeCatalog(ctx.platforms),
  }
  const usage = new TokenUsage({ db: ctx.db })
  const app = createAgentApi({
    ctx: ctx as AccountsContext,
    reads: (options.reads ?? inlineReads)(reader),
    reader,
    usage,
    ...(options.gate ? { gate: options.gate } : {}),
    ...(options.viewerGates ? { viewerGates: options.viewerGates } : {}),
  })
  const rw = createToken(ctx.db, {
    user: adminId(ctx.db),
    label: 'agent',
    permission: 'rw',
  }).secret
  return {
    ctx: ctx as AccountsContext,
    reader,
    usage,
    ids,
    app,
    token: (permission = 'rw', expiresAt = null) =>
      createToken(ctx.db, {
        user: adminId(ctx.db),
        label: permission,
        permission,
        expiresAt,
      }).secret,
    call: async (path, init = {}) => {
      const response = await app.request(`/agent/v1${path}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: {
          Authorization: `Bearer ${init.token ?? rw}`,
          ...(init.body === undefined
            ? {}
            : { 'Content-Type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      return {
        status: response.status,
        json: await response.json(),
        headers: response.headers,
      }
    },
  }
}
