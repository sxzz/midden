# Conventions for coding agents

See `CONTRIBUTING.md` for setup, checks and tests, and `docs/architecture.md` for the structure. This is a public repository.

## Language

- Code, comments, test titles, commit messages and PRs are in English.
- The UI is in Chinese.
- Docs are in Chinese or in English, one language throughout each document.

## Commits

- Format: `type(scope): subject`. Types: feat, fix, perf, style, refactor, test, docs, chore, ci, build. Scopes: server, web, shared, etc.
- The subject is one line of at most about 72 characters, lowercase after the colon, saying what changed.
- A body, when needed, follows a blank line, wrapped at 72 columns: what changed and why, with numbers (timings, sizes, row counts) when there are measurements.
- One commit is one complete change: fold its fix-ups and adjustments into it before pushing.
- The author is the only attribution.

## Public repository

Examples use neutral, made-up values. Deployment domains and hostnames, environment variable values, real accounts and personal preferences stay out of the repository.

## Code

- The server imports only types from `@midden/shared` (`import type`), since Node in the image runs TypeScript directly and strips types only outside `node_modules`.
- Comments explain why.
- Web styling is UnoCSS utilities in rem; follow `web/UNOCSS.md` when touching a component's styles.
- Changes to behaviour or structure come with updates to `docs/architecture.md` and the relevant tests.
- Before committing, run `pnpm lint`, `pnpm typecheck` and the relevant tests, and report failures as they are.
