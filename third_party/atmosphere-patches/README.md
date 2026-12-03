# Atmosphere patches

`third_party/atmosphere` is FxEmbed's `packages/atmosphere`
(https://github.com/FxEmbed/FxEmbed, MIT) at the commit pinned in
`upstream.json`, with the patches in this directory applied in name order and
the repository's `LICENSE.md` as `LICENSE`. `scripts/vendor-atmosphere.ts`
writes it; the result is committed, so installing, CI and the image build need
neither the network nor the script. Never edit `third_party/atmosphere` by
hand: change a patch and regenerate. It keeps upstream's formatting; the
repository's formatter and linter skip `third_party/`.

Each patch is a `git format-patch` file whose message says what it changes and
why.

| Patch | Size | What |
| --- | --- | --- |
| 0001 build: declare cheerio and domhandler, drop the ESLint setup | +4 −39 | pnpm's isolated `node_modules` needs the dependencies transaction.ts imports; midden lints from its root |
| 0002 types: synthetic identifiers in type examples | +23 −23 | captured ids and URLs in `raw/vendor/twitter.d.ts` comments replaced; comments only |
| 0003 twitter: require a request-bound account transport | +10 −292 | `twitterFetch` goes only through `host.twitterProxy` (one account; it owns credentials, deadlines, error classification); no guest token, retries or account pool |
| 0004 twitter: transaction ids from a given page, metadata within 10 s | +9 −1 | `ClientTransaction.fromHTML` for the account's own x.com page; 10 s timeout on the public metadata requests |
| 0005 twitter: leave out media X marks unavailable | +95 −0 | `ext_media_availability.status === 'Unavailable'` media dropped from a status; `processor.test.ts` |
| 0006 twitter: read verified_type from legacy too, keep unknown unknown | +5 −8 | `legacy.verified_type` fallback; no `verified: false` unless X says so |
| 0007 instagram: request-bound authenticated web session | +582 −0 | `InstagramSessionProvider` (`session.ts`, `session.test.ts`); with a session the private API helpers never use the account pool or fall back anonymously |
| 0008 no payload logging | +181 −311 | every `console.*` call outside comments becomes `void 0`; a rule, redone by `strip-logging` |

Dropped when moving to 0d2bc141: midden's own photo-tag patch, since upstream
now converts `features.all.tags` to `APIPhoto.tagged_users` with the same
fields (`id`, `name`, `screen_name`, only when there are tags).

midden's X adapter (`server/src/platforms/x/session.ts`) copies the public
application bearer from upstream's `src/constants.ts` at the pinned commit;
check it when moving the pin.

## Commands

```sh
node scripts/vendor-atmosphere.ts           # rewrite third_party/atmosphere from upstream.json + patches
node scripts/vendor-atmosphere.ts --check   # fail if it differs (CI runs this)
node scripts/vendor-atmosphere.ts edit      # series as commits in .local/atmosphere-patches
node scripts/vendor-atmosphere.ts export    # write that series back as patches, then the copy
node scripts/vendor-atmosphere.ts strip-logging  # redo the no-logging rule in .local/atmosphere-patches
node scripts/vendor-atmosphere.ts rebase <commit or ref>
```

`--repo <url or path>` fetches from another FxEmbed clone (a local one when
offline). Fetching takes a shallow, blob-less copy of the pinned commit and
only the package's files.

## Changing a patch

1. `node scripts/vendor-atmosphere.ts edit`.
2. In `.local/atmosphere-patches`, the patches are commits after the `upstream`
   tag. Amend one (`git rebase -i upstream`, `edit`) or add a commit for a new
   topic; the commit message becomes the patch's description.
3. `node scripts/vendor-atmosphere.ts export`, then build, test and commit the
   patches together with `third_party/atmosphere`.

## Updating upstream

1. Find the newest FxEmbed commit that touches the package, e.g.
   `gh api 'repos/FxEmbed/FxEmbed/commits?path=packages/atmosphere&per_page=1' --jq '.[0].sha'`,
   and read what changed since the pin
   (`git log <pin>..<new> -- packages/atmosphere` in a clone).
2. `node scripts/vendor-atmosphere.ts rebase <new>`. Without conflicts it
   exports at once. On a conflict, resolve it in `.local/atmosphere-patches`
   (`git add`, `git rebase --continue`; `git rebase --skip` drops a patch
   upstream now covers), then `node scripts/vendor-atmosphere.ts export`.
   For the no-logging patch, do not resolve hunks: `git reset --hard HEAD`,
   `node scripts/vendor-atmosphere.ts strip-logging`, `git add -A`,
   `git commit -C REBASE_HEAD`, `git rebase --continue`.
3. Compare the bearer in upstream's `src/constants.ts` with the adapter's.
4. `pnpm install` (the package's dependencies may have moved), `pnpm build`,
   `pnpm typecheck`, `pnpm test` (includes Atmosphere's own tests), the X and
   Instagram adapter fixtures and the e2e tests; then update the table above.
