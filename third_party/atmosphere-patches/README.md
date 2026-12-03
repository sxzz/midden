# Atmosphere patches

`third_party/atmosphere` is FxEmbed's `packages/atmosphere`
(https://github.com/FxEmbed/FxEmbed, MIT) at the commit pinned in
`upstream.json`, with the patches in this directory applied in name order and
the repository's `LICENSE.md` as `LICENSE`. It is not in git:
`scripts/vendor-atmosphere.ts` writes it before `pnpm install` (locally, in
CI's setup action and in the image's build stage), and the root `preinstall`
fails while it is missing or stale. Never edit `third_party/atmosphere` by
hand: change a patch and regenerate. It keeps upstream's formatting; the
repository's formatter and linter skip `third_party/`.

Writing it needs Node only, neither git nor a clone:

1. Download `https://codeload.github.com/FxEmbed/FxEmbed/tar.gz/<commit>`
   (about 5 MB) and read only the package's directory and `LICENSE.md` from
   it.
2. Check those files against `filesSha256` in `upstream.json`: sha256 of a
   listing with one `<mode> <sha256> <path>` line per file (mode 644 or 755,
   paths relative to the package, `LICENSE.md` as `LICENSE`), in path order.
   It covers the contents, not the archive's bytes, which GitHub does not
   promise to keep. `export` records it from the git snapshot of the commit;
   `edit` checks it the same way.
3. Apply the patches in Node, more strictly than `git apply`: each hunk must
   match exactly where it says, and each resulting file must have the blob id
   on the patch's `index` line, so the result is what `git am` gives.
4. Write the files and, last, `.vendored`: a hash of `upstream.json`, the
   patches and the script. While it matches, the script does nothing.

Downloaded archives are kept, once they check out, in `~/.cache/midden`
(`$XDG_CACHE_HOME/midden`, or `MIDDEN_CACHE_DIR`), shared by every checkout,
so regenerating after a patch change works offline. CI caches that directory
per `upstream.json`.

Each patch is a `git format-patch` file whose message says what it changes and
why.

| Patch | Size | What |
| --- | --- | --- |
| 0001 build: declare cheerio and domhandler, drop the ESLint setup | +4 −39 | pnpm's isolated `node_modules` needs the dependencies transaction.ts imports; midden lints from its root |
| 0002 types: synthetic identifiers in type examples | +23 −23 | captured ids and URLs in `raw/vendor/twitter.d.ts` comments replaced; comments only |
| 0003 twitter: require a request-bound account transport | +10 −292 | `twitterFetch` goes only through `host.twitterProxy` (one account; it owns credentials, deadlines, error classification); no guest token, retries or account pool |
| 0004 twitter: transaction ids from a given page, metadata within 10 s | +9 −1 | `ClientTransaction.fromHTML` for the account's own x.com page; 10 s timeout on the public metadata requests |
| 0005 instagram: request-bound authenticated web session | +582 −0 | `InstagramSessionProvider` (`session.ts`, `session.test.ts`); with a session the private API helpers never use the account pool or fall back anonymously |
| 0006 no payload logging | +181 −311 | every `console.*` call outside comments becomes `void 0`; a rule, redone by `strip-logging` |

Dropped when moving to 0d2bc141: midden's own photo-tag patch, since upstream
now converts `features.all.tags` to `APIPhoto.tagged_users` with the same
fields (`id`, `name`, `screen_name`, only when there are tags).

Dropped on 2026-12-04: leaving out media X marks unavailable. It changed what
the processor outputs, so the account path no longer matched the public API;
midden keeps such media as entries marked unavailable on both paths instead
(`docs/architecture.md`, 「平台媒体」).

Dropped on 2026-12-04 for the same reason: reading `verified_type` from
`legacy` too and leaving out `verification` when X says nothing. midden's X
mapping does both, for the public API as far as it can tell
(`docs/architecture.md`, 「X 的认证徽章」).

midden's X adapter (`server/src/platforms/x/session.ts`) copies the public
application bearer from upstream's `src/constants.ts` at the pinned commit;
check it when moving the pin.

## Commands

```sh
node scripts/vendor-atmosphere.ts           # write third_party/atmosphere, unless current
node scripts/vendor-atmosphere.ts --force   # write it anyway
node scripts/vendor-atmosphere.ts status    # fail unless current (the root preinstall)
node scripts/vendor-atmosphere.ts --check   # apply the series to the pinned archive, list where the copy differs
node scripts/vendor-atmosphere.ts edit      # series as commits in .local/atmosphere-patches
node scripts/vendor-atmosphere.ts export    # write that series back as patches, then the copy
node scripts/vendor-atmosphere.ts strip-logging  # redo the no-logging rule in .local/atmosphere-patches
node scripts/vendor-atmosphere.ts rebase <commit or ref>
```

`--repo <path>` takes the pinned commit from a local FxEmbed clone
(`git archive`) instead of GitHub, e.g. offline without a cached archive.
`edit`, `rebase` and `export` work in a git repository and need git; with
`--repo <url or path>` they fetch from another clone. They take a shallow,
blob-less copy of the pinned commit and only the package's files.

## Changing a patch

1. `node scripts/vendor-atmosphere.ts edit`.
2. In `.local/atmosphere-patches`, the patches are commits after the `upstream`
   tag. Amend one (`git rebase -i upstream`, `edit`) or add a commit for a new
   topic; the commit message becomes the patch's description.
3. `node scripts/vendor-atmosphere.ts export`, which also rewrites
   `third_party/atmosphere`; then build, test and commit the patches.

## Updating upstream

1. Find the newest FxEmbed commit that touches the package, e.g.
   `gh api 'repos/FxEmbed/FxEmbed/commits?path=packages/atmosphere&per_page=1' --jq '.[0].sha'`,
   and read what changed since the pin
   (`git log <pin>..<new> -- packages/atmosphere` in a clone).
2. `node scripts/vendor-atmosphere.ts rebase <new>`. Without conflicts it
   exports at once, recording the new commit and its `filesSha256` in
   `upstream.json`. On a conflict, resolve it in `.local/atmosphere-patches`
   (`git add`, `git rebase --continue`; `git rebase --skip` drops a patch
   upstream now covers), then `node scripts/vendor-atmosphere.ts export`.
   For the no-logging patch, do not resolve hunks: `git reset --hard HEAD`,
   `node scripts/vendor-atmosphere.ts strip-logging`, `git add -A`,
   `git commit -C REBASE_HEAD`, `git rebase --continue`.
3. Compare the bearer in upstream's `src/constants.ts` with the adapter's.
4. `pnpm install` (the package's dependencies may have moved), `pnpm build`,
   `pnpm typecheck`, `pnpm test` (includes Atmosphere's own tests), the X and
   Instagram adapter fixtures and the e2e tests; then update the table above.
