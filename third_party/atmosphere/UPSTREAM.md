# Vendored Atmosphere

Source: https://github.com/FxEmbed/FxEmbed
Commit: `7fde93fa99df69f0fac78d6055239c90970a1c77`
Package: `packages/atmosphere`, MIT (see LICENSE).

Local patches: accept request-bound authenticated HTML for transaction initialization; remove trailing whitespace in a source comment; declare cheerio/domhandler dependencies; require a request-bound account transport in twitter/fetch.ts; remove payload logging from provider/helper sources; bound transaction metadata requests to 10 seconds; leave out of a status's media those X marks unavailable (`ext_media_availability.status` `Unavailable`, typed on `TweetMedia`) in twitter/processor.ts, covered by processor.test.ts. The adapter copies the public application bearer from `src/constants.ts` at the same commit. The account transport owns credentials, deadlines and error classification. No guest fallback or account pool is used.

Instagram local patches: add a request-bound browser session and transport to the existing private API helpers; verify the authenticated `PolarisViewer`; resolve profiles and paginate their posts through the authenticated web GraphQL queries; reuse the existing post HTML/GraphQL extractors. This path never resolves the worker account pool or falls back anonymously. GraphQL document IDs and required variables are fixed in `instagram/session.ts` and covered by synthetic fixtures.

To update, compare this snapshot with the pinned commit, import the chosen upstream version and reapply these patches. Run adapter fixtures and cross-language integration tests before changing the recorded commit.

- Replace captured post/media identifiers and URLs in type examples with synthetic values; runtime endpoints are unchanged.
- Remove the upstream ESLint config and `lint:eslint` script; the repository lint ignores vendored sources.
