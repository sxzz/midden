import { Hono } from 'hono'
import * as v from 'valibot'
import { listTitledShares } from '#library/share-list.ts'
import { createShare, revokeShare, setShareSlug } from '#library/shares.ts'
import { json, query, type Env } from './validate.ts'
import type { AccountsContext } from '#accounts/accounts.ts'

/** The owner's public links (shares). */
export function shareRoutes(ctx: AccountsContext) {
  return (
    new Hono<Env>()
      // With `collection`, only the links that make it public; each named by
      // what it shares (Settings → 公开链接).
      .get(
        '/shares',
        query(v.object({ collection: v.optional(v.string()) })),
        (c) => c.json(listTitledShares(ctx, c.req.valid('query').collection)),
      )

      .post(
        '/shares',
        json(
          v.strictObject({
            target: v.picklist(['folder', 'collection']),
            id: v.string(),
          }),
        ),
        (c) =>
          c.json(
            createShare(ctx.db, {
              ...c.req.valid('json'),
              userId: c.get('principal').userId,
            }),
          ),
      )

      // A custom slug, or null for a new random one; the old one stops.
      .patch(
        '/shares/:id',
        json(v.strictObject({ slug: v.nullable(v.string()) })),
        (c) =>
          c.json(
            setShareSlug(ctx.db, c.req.param('id'), c.req.valid('json').slug),
          ),
      )

      .delete('/shares/:id', (c) => {
        revokeShare(ctx.db, c.req.param('id'))
        return c.body(null, 204)
      })
  )
}
