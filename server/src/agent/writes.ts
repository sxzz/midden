import { eq, sql } from 'drizzle-orm'
import * as v from 'valibot'
import { revokeAccount, type AccountsContext } from '#accounts/accounts.ts'
// The agent API's writes, for the admin's `rw` tokens: capturing,
// updating, tags, notes, folders, and pausing background work. They run on
// the web process like the web app's own: each is a small transaction that
// at most enqueues jobs. Nothing deletes content: that is the admin's, in
// the web app, signed in (`adminSession` on /v1).
import { postLink } from '#capture/article-links.ts'
import { OptionsBody, resolveOptions } from '#capture/options.ts'
import { captureURL } from '#capture/records.ts'
import { startPlannedUpdate } from '#capture/update-start.ts'
import { pauseUpdate, resumeUpdate } from '#capture/updates.ts'
import { EveryBody } from '#capture/watch-schedule.ts'
import { editWatch, setWatch } from '#capture/watches.ts'
import { connections } from '#db/schema.ts'
import { readJobControl, writeJobControl } from '#jobs/control.ts'
import { PAUSABLE_TYPES } from '#jobs/queue.ts'
import {
  addTag,
  ensureTag,
  removeTag,
  updateAnnotation,
  type Annotation,
} from '#library/annotations.ts'
import { countWrittenFolder } from '#library/folder-counts.ts'
import { createFolder, folderView, updateFolder } from '#library/folders.ts'
import { isUUID } from '#library/read.ts'
import { revokeShare } from '#library/shares.ts'
import { renameTag } from '#library/tags.ts'
import { writes as canWrite, SYSTEM } from '#users/principal.ts'
import { AgentError, invalid, notFound } from './errors.ts'
import { body, type AgentEnv } from './http.ts'
import {
  findFolder,
  findTags,
  savedAccount,
  type AgentReader,
  type Kind,
  type ReadBase,
} from './query.ts'
import { folderJson, runRead } from './reads.ts'
import type { Reads } from './runner.ts'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import type { BlankSchema } from 'hono/types'

/** Writes need the admin's read and write token; a user's only reads (until step 3). */
const writes: MiddlewareHandler<AgentEnv> = async (c, next) => {
  if (!canWrite(c.get('principal')))
    throw new AgentError(
      'forbidden',
      'This token only reads. Writing needs a read and write (rw) token of the admin’s.',
    )
  await next()
}

/** A folder's query, its order and the zone its relative dates count in. */
const FolderBody = {
  query: v.optional(v.pipe(v.string(), v.maxLength(16_384))),
  sort: v.optional(
    v.picklist([
      '',
      'relevance',
      'published',
      'saved',
      'updated',
      'storage',
      'followers',
      'following',
    ]),
  ),
  order: v.optional(v.picklist(['', 'asc', 'desc'])),
  tz: v.optional(v.pipe(v.string(), v.maxLength(64))),
}

const annotationJson = (id: string, a: Annotation) => ({
  id,
  tags: a.tags,
  note: a.note,
})

const idempotencyKey = (c: Context) =>
  c.req.header('Idempotency-Key') || undefined

const statusUrl = (id: string) => `/agent/v1/updates/${id}`

/** A saved post's id, or not_found: also for an account's. */
function savedPost(r: AgentReader, ref: string): string {
  const id = isUUID(ref) ? ref.toLowerCase() : ''
  const found = id
    ? r.db.get<{ id: string }>(sql`
        SELECT k.collection_id AS id FROM catalog k
        JOIN library l ON l.collection_id = k.collection_id
        WHERE k.collection_id = ${id} AND coalesce(k.root_kind, '') NOT LIKE '%.profile'`)
    : undefined
  if (!found) throw notFound(`No saved post has the id ${ref}.`)
  return found.id
}

/** The writes, on the agent API's app. */
export function writeRoutes(
  app: Hono<AgentEnv, BlankSchema, '/agent/v1'>,
  o: { ctx: AccountsContext; reader: ReadBase; reads: Reads },
) {
  const { ctx, reads } = o
  const { types } = o.reader
  const parse = body
  // What a write reads first, as the request's principal (the admin).
  const as = (c: Context<AgentEnv>): AgentReader => ({
    ...o.reader,
    principal: c.get('principal'),
  })
  const target = (
    c: Context<AgentEnv>,
    kind: Kind,
    ref: string,
    platform?: string,
  ) =>
    kind === 'posts'
      ? savedPost(as(c), ref)
      : savedAccount(as(c), ref, platform)

  // --- Capturing ----------------------------------------------------------
  app.post('/captures', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({
        url: v.pipe(v.string(), v.maxLength(8192)),
        options: v.optional(OptionsBody),
      }),
    )
    const job = captureURL(
      ctx,
      // An article's own link, as its post (`postLink`).
      await postLink(ctx, input.url),
      as(c).principal.userId,
      idempotencyKey(c),
      resolveOptions(input.options),
    )
    return c.json(
      {
        record_id: job.submissionId,
        ...(job.collectionId ? { collection_id: job.collectionId } : {}),
        state: job.state,
        status_url: statusUrl(job.submissionId),
      },
      202,
    )
  })

  app.post('/updates', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({
        target: v.union([
          v.strictObject({ post: v.string() }),
          v.strictObject({
            account: v.string(),
            platform: v.optional(v.string()),
          }),
          v.strictObject({ folder: v.string() }),
          v.strictObject({
            ids: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(500)),
          }),
        ]),
        options: v.optional(OptionsBody),
        older: v.optional(v.boolean()),
      }),
    )
    const t = input.target
    // What the target holds is read on a read thread; the update is
    // written here, and its status read there again.
    const id = await startPlannedUpdate(
      ctx,
      'post' in t
        ? { target: 'collection', id: savedPost(as(c), t.post) }
        : 'account' in t
          ? {
              target: 'collection',
              id: savedAccount(as(c), t.account, t.platform),
            }
          : 'folder' in t
            ? { target: 'folder', id: findFolder(as(c), t.folder).id }
            : { target: 'many', ids: t.ids.map((ref) => ref.toLowerCase()) },
      {
        options: resolveOptions(input.options),
        older: input.older,
        key: idempotencyKey(c),
        userId: as(c).principal.userId,
      },
      (target) => reads.run(c.get('principal'), 'updatePlan', target),
    )
    return c.json(
      {
        update_id: id,
        status_url: statusUrl(id),
        ...(await reads.run(c.get('principal'), 'status', { id })),
      },
      202,
    )
  })

  for (const op of ['pause', 'resume'] as const)
    app.post(`/updates/:id/${op}`, writes, async (c) => {
      const raw = c.req.param('id')
      if (!isUUID(raw)) throw notFound()
      const id = raw.toLowerCase()
      const principal = c.get('principal')
      if (op === 'pause')
        pauseUpdate(ctx, id, await reads.run(principal, 'updateRecord', { id }))
      else resumeUpdate(ctx, id)
      return c.json(await reads.run(principal, 'status', { id }))
    })

  // All background work, or some job types (Admin Panel -> Background Jobs).
  app.patch('/jobs', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({
        paused: v.optional(v.boolean()),
        paused_types: v.optional(v.array(v.picklist(PAUSABLE_TYPES))),
      }),
    )
    const control = readJobControl(ctx.db)
    writeJobControl(ctx.db, {
      paused: input.paused ?? control.paused,
      types: input.paused_types ?? control.types,
    })
    return c.json(runRead(as(c), 'queue', {}))
  })

  // --- Scheduled updates --------------------------------------------------
  // Watching an account or a folder: one watch per target, so a second
  // PUT changes it. Turning one off is `enabled: false`; deleting is the
  // owner's, in the web app.
  const watchOf = (c: Context<AgentEnv>, id: string) => {
    const [watch] = (
      runRead(as(c), 'watches', { id }) as {
        items: unknown[]
      }
    ).items
    if (!watch) throw notFound()
    return watch
  }
  app.put('/watches', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({
        target: v.union([
          v.strictObject({
            account: v.string(),
            platform: v.optional(v.string()),
          }),
          v.strictObject({ folder: v.string() }),
        ]),
        every: EveryBody,
        time_zone: v.optional(v.string()),
        options: v.optional(OptionsBody),
      }),
    )
    const t = input.target
    const id = setWatch(
      ctx,
      'folder' in t
        ? { target: 'folder', id: findFolder(as(c), t.folder).id }
        : {
            target: 'collection',
            id: savedAccount(as(c), t.account, t.platform),
          },
      {
        every: input.every,
        timeZone: input.time_zone,
        options: resolveOptions(input.options),
        userId: as(c).principal.userId,
        admin: as(c).principal.role === 'admin',
      },
    )
    return c.json(watchOf(c, id))
  })
  app.patch('/watches/:id', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({
        every: v.optional(EveryBody),
        time_zone: v.optional(v.string()),
        options: v.optional(OptionsBody),
        enabled: v.optional(v.boolean()),
      }),
    )
    const id = c.req.param('id')
    if (!isUUID(id)) throw notFound()
    // The token's user's own watches only: this API has no site-wide view.
    watchOf(c, id.toLowerCase())
    const { principal } = as(c)
    editWatch(
      ctx,
      id.toLowerCase(),
      {
        every: input.every,
        timeZone: input.time_zone,
        options: input.options && resolveOptions(input.options),
        enabled: input.enabled,
      },
      { userId: principal.userId, admin: principal.role === 'admin' },
    )
    return c.json(watchOf(c, id.toLowerCase()))
  })

  // --- Public links and capture accounts --------------------------------
  // Neither deletes content: a revoked link stops showing what it showed,
  // and a revoked capture account's credential goes, its captures stay.
  app.post('/shares/:id/revoke', writes, (c) => {
    const id = c.req.param('id')
    revokeShare(ctx.db, id)
    return c.json({ id, revoked: true })
  })
  app.post('/capture-accounts/:id/revoke', writes, (c) => {
    const id = c.req.param('id')
    const found = ctx.db
      .select({ state: connections.state })
      .from(connections)
      .where(eq(connections.id, id))
      .get()
    if (!found || found.state === 'revoked')
      throw notFound('No capture account has this id.')
    revokeAccount(ctx, id)
    return c.json({ id, revoked: true })
  })

  // --- Tags -------------------------------------------------------------
  app.post('/tags', writes, async (c) => {
    const { name } = await parse(c, v.strictObject({ name: v.string() }))
    const user = as(c).principal.userId
    const tag = ctx.db.transaction((tx) => ensureTag(tx, user, name))
    return c.json(tag)
  })

  // Renaming to another tag's name merges the two.
  app.patch('/tags/:id', writes, async (c) => {
    const { name } = await parse(c, v.strictObject({ name: v.string() }))
    const [tag] = findTags(as(c), [c.req.param('id')])
    return c.json(renameTag(ctx.db, as(c).principal.userId, tag!.id, name))
  })

  app.post('/tags/:id/merge', writes, async (c) => {
    const { into } = await parse(c, v.strictObject({ into: v.string() }))
    const [from, to] = findTags(as(c), [c.req.param('id'), into])
    if (from!.id === to!.id) throw invalid('A tag cannot merge into itself.')
    return c.json(renameTag(ctx.db, as(c).principal.userId, from!.id, to!.name))
  })

  // --- Tags and notes on posts and accounts ---------------------------------
  for (const kind of ['posts', 'accounts'] as const) {
    app.post(`/${kind}/:id/tags`, writes, async (c) => {
      const { tag } = await parse(c, v.strictObject({ tag: v.string() }))
      const id = target(c, kind, c.req.param('id'), c.req.query('platform'))
      return c.json(
        annotationJson(
          id,
          addTag(
            ctx.db,
            as(c).principal.userId,
            id,
            isUUID(tag) ? { id: tag.toLowerCase() } : { name: tag },
          ),
        ),
      )
    })
    app.delete(`/${kind}/:id/tags/:tag`, writes, (c) => {
      const id = target(c, kind, c.req.param('id'), c.req.query('platform'))
      const [tag] = findTags(as(c), [c.req.param('tag')])
      return c.json(
        annotationJson(
          id,
          removeTag(ctx.db, as(c).principal.userId, id, tag!.id),
        ),
      )
    })
    app.put(`/${kind}/:id/note`, writes, async (c) => {
      const { note } = await parse(c, v.strictObject({ note: v.string() }))
      const id = target(c, kind, c.req.param('id'), c.req.query('platform'))
      return c.json(
        annotationJson(
          id,
          updateAnnotation(ctx.db, as(c).principal.userId, id, { note }),
        ),
      )
    })
    app.delete(`/${kind}/:id/note`, writes, (c) => {
      const id = target(c, kind, c.req.param('id'), c.req.query('platform'))
      return c.json(
        annotationJson(
          id,
          updateAnnotation(ctx.db, as(c).principal.userId, id, { note: '' }),
        ),
      )
    })
  }

  // --- Folders ----------------------------------------------------------
  // A folder made or given a new query is counted once on a read thread.
  const counted = async (id: string) => {
    await countWrittenFolder(
      ctx.db,
      id,
      // Stored for everyone, as the worker counts it.
      (folderId) => reads.run(SYSTEM, 'folderCounts', { id: folderId }),
      ctx.logger,
      types,
    )
    return folderView(ctx.db, id, types)
  }
  app.post('/folders', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({
        name: v.string(),
        ...FolderBody,
        query: FolderBody.query.wrapped,
      }),
    )
    const { id } = createFolder(ctx.db, as(c).principal.userId, input, types)
    return c.json(folderJson(as(c), await counted(id)), 201)
  })

  app.patch('/folders/:id', writes, async (c) => {
    const input = await parse(
      c,
      v.strictObject({ name: v.optional(v.string()), ...FolderBody }),
    )
    const { id } = findFolder(as(c), c.req.param('id'))
    const folder = updateFolder(
      ctx.db,
      as(c).principal.userId,
      id,
      input,
      types,
    )
    const changed = [input.query, input.tz].some((x) => x !== undefined)
    return c.json(folderJson(as(c), changed ? await counted(id) : folder))
  })
}
