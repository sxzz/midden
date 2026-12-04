import { Buffer } from 'node:buffer'
import { Hono } from 'hono'
import * as v from 'valibot'
import {
  addAccount,
  addScope,
  checkAccount,
  listAccounts,
  revokeAccount,
  selectAccount,
  type AccountsContext,
} from '#accounts/accounts.ts'
import { AppError } from '#errors.ts'
import {
  listTags,
  readAnnotation,
  updateAnnotation,
} from '#library/annotations.ts'
import {
  deleteCollection,
  deleteCollections,
  planDeletion,
} from '#library/delete.ts'
import { deleteTag, renameTag } from '#library/tags.ts'
import { adminSession, members, readCtx, sessionOnly } from './auth.ts'
import { inline, readOnly, type NamedRead } from './offload.ts'
import { json, type Env } from './validate.ts'
import type { AccountLogins } from '#accounts/telegram-login.ts'

const accountJson = (
  a: ReturnType<typeof listAccounts>['accounts'][number],
) => ({
  id: a.id,
  name: a.name,
  ...(a.username ? { username: a.username } : {}),
  state: a.state,
  platform: a.platform,
  scope: a.scope,
  selected: a.selected,
})

/**
 * Whose captures an account is for: `shared` (the default) for every
 * user's, `personal` for those of the user adding it alone.
 */
const Scope = v.picklist(['shared', 'personal'])

/** What deleting a selection takes: its collections, and their posts. */
const Deletion = v.strictObject({
  ids: v.pipe(v.array(v.string()), v.minLength(1)),
  with_posts: v.optional(v.boolean()),
})

export function accountRoutes(
  ctx: AccountsContext,
  read: NamedRead,
  /** Telegram's sign-in by QR code; absent where the process has none. */
  logins?: AccountLogins,
) {
  const login = () => {
    if (!logins) throw new AppError('unsupported')
    return logins
  }
  const accounts = (userId: string) => {
    const { platforms, accounts } = listAccounts(ctx, userId)
    return {
      platforms: platforms.map((p) => ({
        id: p.id,
        name: p.name,
        ...(p.help ? { help: p.help } : {}),
        public: p.public,
        can_add: p.canAdd,
        ...(p.login ? { login: p.login } : {}),
        ...(p.selected ? { selected_account_id: p.selected } : {}),
        // What everyone's captures go through unless they chose their own.
        ...(p.everyones ? { shared_account_id: p.everyones } : {}),
        ...(p.readsFor.length ? { reads_for: p.readsFor } : {}),
      })),
      accounts: accounts.map(accountJson),
    }
  }

  return (
    new Hono<Env>()
      // The platforms are this process's; the rest is two small reads.
      // The shared accounts and one's own (Q143).
      .get('/accounts', inline, members, (c) =>
        c.json(accounts(c.get('principal').userId)),
      )

      // Anyone adds personal accounts; shared ones are the admin's (Q119).
      .post(
        '/accounts',
        members,
        json(
          v.strictObject({
            platform: v.string(),
            credential: v.pipe(v.string(), v.maxLength(65_536)),
            name: v.optional(v.string()),
            scope: v.optional(Scope),
          }),
        ),
        async (c) => {
          const input = c.req.valid('json')
          const { userId } = c.get('principal')
          const scope = addScope(ctx.db, userId, input.scope)
          const { id } = await addAccount(
            ctx,
            input.platform,
            { credential: Buffer.from(input.credential), name: input.name },
            { userId, scope },
          )
          // The web app names the account it just added from this response.
          const account = listAccounts(ctx, userId).accounts.find(
            (a) => a.id === id,
          )!
          return c.json(accountJson(account))
        },
      )

      // Signing an account in where the platform does it itself
      // (Telegram's QR code, `platforms/telegram/login.ts`). A login is
      // this process's own state: its reads stay here too.
      .post(
        '/account-logins',
        members,
        json(
          v.strictObject({
            platform: v.literal('telegram'),
            name: v.optional(v.pipe(v.string(), v.maxLength(100))),
            scope: v.optional(Scope),
          }),
        ),
        (c) => {
          const { name, scope } = c.req.valid('json')
          const { userId } = c.get('principal')
          return c.json(
            login().start(userId, {
              name,
              scope: addScope(ctx.db, userId, scope),
            }),
          )
        },
      )
      .get('/account-logins/:id', inline, members, (c) =>
        c.json(login().view(c.req.param('id'), c.get('principal').userId)),
      )
      // The account's two-step verification password, which goes to the
      // check with Telegram and nowhere else.
      .post(
        '/account-logins/:id/password',
        members,
        json(
          v.strictObject({
            password: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
          }),
        ),
        (c) =>
          c.json(
            login().password(
              c.req.param('id'),
              c.get('principal').userId,
              c.req.valid('json').password,
            ),
          ),
      )
      .delete('/account-logins/:id', members, (c) => {
        login().cancel(c.req.param('id'), c.get('principal').userId)
        return c.body(null, 204)
      })

      .put(
        '/accounts/selection',
        members,
        json(v.strictObject({ platform: v.string(), account_id: v.string() })),
        (c) => {
          const input = c.req.valid('json')
          const { userId } = c.get('principal')
          selectAccount(ctx, input.platform, input.account_id, userId)
          return c.json(accounts(userId))
        },
      )

      // One's own; shared ones the admin's alone.
      .post('/accounts/:id/check', members, async (c) => {
        await checkAccount(ctx, c.req.param('id'), c.get('principal').userId)
        return c.body(null, 204)
      })

      .delete('/accounts/:id', members, (c) => {
        revokeAccount(ctx, c.req.param('id'), c.get('principal').userId)
        return c.body(null, 204)
      })

      .get('/tags', members, (c) => c.json(listTags(readCtx(ctx, c))))

      .patch(
        '/tags/:id',
        members,
        json(v.strictObject({ name: v.string() })),
        (c) =>
          c.json(
            renameTag(
              ctx.db,
              c.get('principal').userId,
              c.req.param('id'),
              c.req.valid('json').name,
            ),
          ),
      )

      // One's own tags, by session: what goes is one's organisation, not content.
      .delete('/tags/:id', sessionOnly, members, (c) => {
        deleteTag(ctx.db, c.get('principal').userId, c.req.param('id'))
        return c.body(null, 204)
      })

      .get('/collections/:id/annotation', members, (c) =>
        c.json(
          readAnnotation(ctx.db, c.get('principal').userId, c.req.param('id')),
        ),
      )

      .patch(
        '/collections/:id/annotation',
        members,
        json(
          v.strictObject({
            note: v.optional(v.string()),
            tag_ids: v.optional(v.array(v.string())),
            tag_names: v.optional(v.array(v.string())),
          }),
        ),
        (c) => {
          const input = c.req.valid('json')
          return c.json(
            updateAnnotation(
              ctx.db,
              c.get('principal').userId,
              c.req.param('id'),
              {
                note: input.note,
                tagIds: input.tag_ids,
                tagNames: input.tag_names,
              },
            ),
          )
        },
      )

      .delete('/collections/:id', adminSession, (c) => {
        deleteCollection(ctx.db, c.req.param('id'))
        return c.body(null, 204)
      })

      // The dry run the confirmation states its counts from.
      .post('/collections/delete/preview', readOnly, json(Deletion), (c) => {
        const input = c.req.valid('json')
        return c.json(
          planDeletion(ctx.db, input.ids, { withPosts: input.with_posts })
            .counts,
        )
      })
      // Planned on a read thread; written as planned unless that changed.
      .post('/collections/delete', adminSession, json(Deletion), async (c) => {
        const input = c.req.valid('json')
        const withPosts = !!input.with_posts
        return c.json(
          deleteCollections(ctx.db, input.ids, {
            withPosts,
            plan: await read(c.get('principal'), 'deletionPlan', {
              ids: input.ids,
              withPosts,
            }),
          }),
        )
      })
  )
}
