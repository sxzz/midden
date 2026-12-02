import { Hono, type Context } from 'hono'
import * as v from 'valibot'
import { OptionsBody, optionsJson, resolveOptions } from '#capture/options.ts'
import { initiators, type Initiator } from '#capture/owners.ts'
import { EveryBody } from '#capture/watch-schedule.ts'
import {
  deleteWatch,
  editWatch,
  listWatches,
  setWatch,
  USER_WATCHES,
  type WatchActor,
  type WatchView,
} from '#capture/watches.ts'
import { AppError } from '#errors.ts'
import { members, sessionOnly, siteWide } from './auth.ts'
import { json, query, type Env } from './validate.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

const Target = v.picklist(['collection', 'folder'])

/**
 * A watch as whoever asks sees it: theirs as it is; anyone else's (the
 * admin's view of the site) with whose it is (`by`), and a folder's without
 * the folder's name, which is its user's alone (Q127).
 */
function watchJson(w: WatchView, by?: Initiator) {
  const own = by === undefined
  return {
    id: w.id,
    ...(own ? {} : { by }),
    target: w.target,
    target_id: w.targetId,
    ...(w.name && (own || w.target !== 'folder') ? { name: w.name } : {}),
    ...(w.handle ? { handle: w.handle } : {}),
    ...(w.url ? { url: w.url } : {}),
    every: { count: w.every.count, unit: w.every.unit },
    time_zone: w.timeZone,
    options: optionsJson(w.options),
    enabled: w.enabled,
    next_run_at: w.nextRunAt.toISOString(),
    ...(w.error ? { error: w.error } : {}),
    created_at: w.createdAt.toISOString(),
    ...(w.lastRun
      ? {
          last_run: {
            id: w.lastRun.id,
            state: w.lastRun.state,
            done: w.lastRun.done,
            ...(w.lastRun.paused ? { paused: true } : {}),
            ...(w.lastRun.stopped ? { stopped: true } : {}),
            created_at: w.lastRun.createdAt.toISOString(),
          },
        }
      : {}),
  }
}

/** Who acts: the asker, with the admin's reach and limits or a user's. */
const actorOf = (c: Context<Env>): WatchActor => {
  const { userId, role } = c.get('principal')
  return { userId, admin: role === 'admin' }
}

/**
 * Scheduled updates: watches of saved profiles and folders, each user's
 * own (docs/design/multi-user.md §10.6). The admin also sees everyone's
 * (`scope=all`) and pauses, changes or deletes anyone's (Q134).
 */
export function watchRoutes(ctx: AccountsContext) {
  const one = (id: string, asker: string) => {
    const [found] = listWatches(ctx.db, { id })
    if (!found) throw new AppError('not_found')
    return found.userId === asker
      ? watchJson(found)
      : watchJson(found, initiators(ctx.db, [found.userId])(found.userId))
  }
  return (
    new Hono<Env>()
      // One's own watches, or the one of a target (none or one item); the
      // admin's whole site with `scope=all`. A user's list says how many
      // they may have.
      .get(
        '/watches',
        members,
        query(
          v.object({
            target: v.optional(Target),
            id: v.optional(v.string()),
            scope: v.optional(v.string()),
          }),
        ),
        (c) => {
          const q = c.req.valid('query')
          const { userId, role } = c.get('principal')
          const all = siteWide(c, q.scope)
          const target =
            q.target && q.id ? { target: q.target, id: q.id } : undefined
          const items = listWatches(ctx.db, {
            target,
            ...(all ? {} : { userId }),
          })
          const named = initiators(
            ctx.db,
            items.map((w) => w.userId),
          )
          return c.json({
            items: items.map((w) =>
              w.userId === userId
                ? watchJson(w)
                : watchJson(w, named(w.userId)),
            ),
            ...(role === 'admin' || all || target
              ? {}
              : {
                  limit: {
                    max: USER_WATCHES,
                    used: listWatches(ctx.db, { userId }).length,
                  },
                }),
          })
        },
      )

      // Watch a target, or change one's watch of it: one per user and
      // target, within a user's limits.
      .put(
        '/watches',
        members,
        json(
          v.strictObject({
            target: Target,
            id: v.string(),
            every: EveryBody,
            /** The owner's, for months and years; the browser's. */
            time_zone: v.optional(v.string()),
            options: v.optional(OptionsBody),
          }),
        ),
        (c) => {
          const body = c.req.valid('json')
          const id = setWatch(
            ctx,
            { target: body.target, id: body.id },
            {
              every: body.every,
              timeZone: body.time_zone,
              options: resolveOptions(body.options),
              ...actorOf(c),
            },
          )
          return c.json(one(id, c.get('principal').userId))
        },
      )

      .patch(
        '/watches/:id',
        members,
        json(
          v.strictObject({
            every: v.optional(EveryBody),
            time_zone: v.optional(v.string()),
            options: v.optional(OptionsBody),
            enabled: v.optional(v.boolean()),
          }),
        ),
        (c) => {
          const body = c.req.valid('json')
          const id = c.req.param('id')
          editWatch(
            ctx,
            id,
            {
              every: body.every,
              timeZone: body.time_zone,
              options: body.options && resolveOptions(body.options),
              enabled: body.enabled,
            },
            actorOf(c),
          )
          return c.json(one(id, c.get('principal').userId))
        },
      )

      .delete('/watches/:id', sessionOnly, members, (c) => {
        deleteWatch(ctx.db, c.req.param('id'), actorOf(c))
        return c.body(null, 204)
      })
  )
}
