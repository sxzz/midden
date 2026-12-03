// Atmosphere (FxEmbed's `packages/atmosphere`) is kept as upstream plus a
// patch series: `third_party/atmosphere-patches/upstream.json` pins the
// commit, the `*.patch` files there are applied in name order, and the result
// is committed as `third_party/atmosphere` so installs, CI and the image build
// need neither the network nor this script. See the README beside the patches.
//
//   node scripts/vendor-atmosphere.ts            write third_party/atmosphere
//   node scripts/vendor-atmosphere.ts --check    fail if it differs from pin + patches
//   node scripts/vendor-atmosphere.ts rebase <commit>
//                                                 move the series onto another upstream commit
//   node scripts/vendor-atmosphere.ts edit       check the series out to change it
//   node scripts/vendor-atmosphere.ts export     write the changed series back, then the copy
//   node scripts/vendor-atmosphere.ts strip-logging
//                                                 redo the no-logging patch in the checked-out series
//
// `--repo <url or path>` fetches from another clone of FxEmbed than the one
// recorded in upstream.json, e.g. a local one when offline.
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

export interface Upstream {
  repository: string
  commit: string
  path: string
}

export interface Options {
  /** The midden checkout. */
  root: string
  /** Where to fetch FxEmbed from instead of `upstream.json`'s repository. */
  repo?: string
}

export const PATCHES = 'third_party/atmosphere-patches'
export const TARGET = 'third_party/atmosphere'
/** Where `rebase` and `edit` leave the series for `export` (git-ignored). */
export const WORKDIR = '.local/atmosphere-patches'
/** Left alone in the target: the build output and installed packages. */
const KEEP = new Set(['node_modules', 'dist'])
const UPSTREAM_TAG = 'upstream'
const TRAILER = 'Upstream-Commit'

// The series' commits are local and thrown away; a fixed identity and date
// keep them independent of whoever runs this, and nothing of theirs ends up
// in the exported patches.
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'midden',
  GIT_AUTHOR_EMAIL: 'midden@example.invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'midden',
  GIT_COMMITTER_EMAIL: 'midden@example.invalid',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
  // Nothing from the user's or system's git config (prefixes, signing,
  // hooks) may change the commits or the exported patches.
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}
const REMOTE = 'fxembed'

function git(
  cwd: string,
  args: string[],
  input?: string,
  env?: Record<string, string>,
): string {
  return execFileSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  }).trim()
}

export function readUpstream(root: string): Upstream {
  return JSON.parse(
    readFileSync(path.join(root, PATCHES, 'upstream.json'), 'utf8'),
  ) as Upstream
}

function writeUpstream(root: string, upstream: Upstream) {
  writeFileSync(
    path.join(root, PATCHES, 'upstream.json'),
    `${JSON.stringify(upstream, null, 2)}\n`,
  )
}

export function patchFiles(root: string): string[] {
  const dir = path.join(root, PATCHES)
  return readdirSync(dir)
    .filter((name) => name.endsWith('.patch'))
    .toSorted()
    .map((name) => path.join(dir, name))
}

/**
 * Commits the package at `commit` (its directory as the root, with the
 * repository's LICENSE.md as LICENSE) on top of `parent`, and returns it.
 */
function snapshot(
  work: string,
  upstream: Upstream,
  commit: string,
  parent?: string,
): string {
  // Only the trees are needed up front: checking the package out fetches
  // its blobs (the remote becomes a promisor), not the whole repository's.
  // A local clone as the source ignores the filter and sends everything.
  git(work, [
    'fetch',
    '--quiet',
    '--depth=1',
    '--no-tags',
    '--filter=blob:none',
    REMOTE,
    commit,
  ])
  // A separate index, so a rebase in progress keeps its own.
  const index = { GIT_INDEX_FILE: path.join(work, '.git', 'snapshot-index') }
  git(work, ['read-tree', `${commit}:${upstream.path}`], undefined, index)
  const license = git(work, ['rev-parse', `${commit}:LICENSE.md`])
  git(
    work,
    ['update-index', '--add', '--cacheinfo', `100644,${license},LICENSE`],
    undefined,
    index,
  )
  const tree = git(work, ['write-tree'], undefined, index)
  rmSync(index.GIT_INDEX_FILE)
  const message = `Atmosphere at FxEmbed ${commit.slice(0, 12)}\n\n${TRAILER}: ${commit}\n`
  return git(
    work,
    ['commit-tree', tree, ...(parent ? ['-p', parent] : [])],
    message,
  )
}

/** A repository in `work` with the series applied on the pinned commit. */
function prepare(work: string, options: Options) {
  const upstream = readUpstream(options.root)
  mkdirSync(work, { recursive: true })
  git(work, ['init', '--quiet', '--initial-branch=series'])
  git(work, ['config', 'user.name', GIT_ENV.GIT_AUTHOR_NAME])
  git(work, ['config', 'user.email', GIT_ENV.GIT_AUTHOR_EMAIL])
  git(work, ['remote', 'add', REMOTE, options.repo ?? upstream.repository])
  const base = snapshot(work, upstream, upstream.commit)
  git(work, ['tag', UPSTREAM_TAG, base])
  git(work, ['reset', '--quiet', '--hard', base])
  const patches = patchFiles(options.root)
  if (patches.length > 0)
    git(work, ['am', '--quiet', '--3way', '--whitespace=nowarn', ...patches])
  return { upstream, base }
}

/** Every file below `dir` but the KEEP directories at its top. */
function listFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const name = path.posix.join(prefix, entry.name)
      if (!prefix && KEEP.has(entry.name)) return []
      return entry.isDirectory() ? listFiles(dir, name) : [name]
    })
    .toSorted()
}

function upstreamNote(upstream: Upstream) {
  return `# Atmosphere

FxEmbed's \`${upstream.path}\` at
${upstream.repository.replace(/\.git$/, '')}/tree/${upstream.commit}/${upstream.path}
with the patches in \`${PATCHES}\` applied. MIT, see LICENSE.

Generated by \`scripts/vendor-atmosphere.ts\`: do not edit these files, change
the patches instead (see \`${PATCHES}/README.md\`).
`
}

/** The tree pin + patches give, as path -> contents. */
function build(options: Options): Map<string, Buffer> {
  const work = mkdtempSync(path.join(tmpdir(), 'midden-atmosphere-'))
  try {
    const { upstream } = prepare(work, options)
    const files = new Map<string, Buffer>()
    for (const name of git(work, ['ls-files', '-z']).split('\0'))
      if (name) files.set(name, readFileSync(path.join(work, name)))
    files.set('UPSTREAM.md', Buffer.from(upstreamNote(upstream)))
    return files
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** Replaces the vendored copy with pin + patches. */
export function write(options: Options) {
  const files = build(options)
  const target = path.join(options.root, TARGET)
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(target))
    if (!KEEP.has(name)) rmSync(path.join(target, name), { recursive: true })
  for (const [name, contents] of files) {
    mkdirSync(path.dirname(path.join(target, name)), { recursive: true })
    writeFileSync(path.join(target, name), contents)
  }
  return files.size
}

/** The files where the vendored copy differs from pin + patches. */
export function check(options: Options): string[] {
  const files = build(options)
  const target = path.join(options.root, TARGET)
  const present = listFiles(target)
  const differing = present.filter((name) => {
    const expected = files.get(name)
    return !expected || !expected.equals(readFileSync(path.join(target, name)))
  })
  const missing = [...files.keys()].filter((name) => !present.includes(name))
  return [...differing, ...missing].toSorted()
}

/** Checks the series out in WORKDIR, on the pinned commit. */
export function edit(options: Options) {
  const work = path.join(options.root, WORKDIR)
  rmSync(work, { recursive: true, force: true })
  prepare(work, options)
  return work
}

/**
 * Moves the series onto `commit`. Returns false when a patch conflicts: the
 * rebase then waits in WORKDIR to be finished by hand before `export`.
 */
export function rebase(options: Options, commit: string): boolean {
  const work = edit(options)
  const upstream = readUpstream(options.root)
  const base = git(work, ['rev-parse', UPSTREAM_TAG])
  // A branch or tag name is pinned as the commit it points to now.
  const resolved = /^[0-9a-f]{40}$/.test(commit)
    ? commit
    : git(work, ['ls-remote', REMOTE, commit]).split('\t', 1)[0]
  if (!resolved) throw new Error(`${commit} is neither a full commit nor a ref`)
  const next = snapshot(work, upstream, resolved, base)
  git(work, ['tag', '--force', UPSTREAM_TAG, next])
  try {
    git(work, ['rebase', '--quiet', '--onto', next, base, 'series'])
    return true
  } catch (error) {
    // A conflict leaves the rebase waiting; anything else is a real failure.
    if (existsSync(path.join(work, '.git', 'rebase-merge'))) return false
    throw error
  }
}

/** Writes WORKDIR's series and upstream commit back, then the vendored copy. */
export function exportSeries(options: Options) {
  const work = path.join(options.root, WORKDIR)
  if (
    existsSync(path.join(work, '.git', 'rebase-merge')) ||
    existsSync(path.join(work, '.git', 'rebase-apply'))
  )
    throw new Error(
      `${WORKDIR}: finish the rebase first (git rebase --continue)`,
    )
  if (git(work, ['status', '--porcelain']))
    throw new Error(`${WORKDIR}: commit or discard the changes first`)
  const message = git(work, ['log', '-1', '--format=%B', UPSTREAM_TAG])
  const commit = new RegExp(`^${TRAILER}: ([0-9a-f]{40})$`, 'm').exec(
    message,
  )?.[1]
  if (!commit) throw new Error(`${WORKDIR}: no ${TRAILER} on ${UPSTREAM_TAG}`)

  const out = mkdtempSync(path.join(tmpdir(), 'midden-atmosphere-patches-'))
  try {
    git(work, [
      'format-patch',
      '--quiet',
      '--zero-commit',
      '--no-signature',
      '--no-numbered',
      '--output-directory',
      out,
      `${UPSTREAM_TAG}..series`,
    ])
    for (const file of patchFiles(options.root)) rmSync(file)
    for (const name of readdirSync(out).toSorted()) {
      // Dates only change with each export; `git am` does not need them.
      const text = readFileSync(path.join(out, name), 'utf8').replace(
        /^Date: .*\n/m,
        '',
      )
      writeFileSync(path.join(options.root, PATCHES, name), text)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
  writeUpstream(options.root, { ...readUpstream(options.root), commit })
  write(options)
  rmSync(work, { recursive: true, force: true })
  return commit
}

const CONSOLE_CALL = /console\.(?:log|error|warn|info|debug)\s*\(/g

/** The index just past the string or template literal starting at `i`. */
function skipString(source: string, i: number): number {
  const quote = source[i]
  for (let j = i + 1; j < source.length; j++) {
    const c = source[j]
    if (c === '\\') j++
    else if (quote === '`' && c === '$' && source[j + 1] === '{')
      j = skipNested(source, j + 1, '{', '}') - 1
    else if (c === quote) return j + 1
  }
  throw new Error('Unterminated string')
}

/** The index just past the bracket closing the one at `i`. */
function skipNested(source: string, i: number, open: string, close: string) {
  let depth = 0
  for (let j = i; j < source.length; j++) {
    const c = source[j]!
    if (`'"\``.includes(c)) j = skipString(source, j) - 1
    else if (c === open) depth++
    else if (c === close && --depth === 0) return j + 1
  }
  throw new Error(`Unbalanced ${open}`)
}

/**
 * The no-logging patch as a rule: every `console.*` call outside comments
 * becomes `void 0` (a whole statement `void 0;`), so the code around it and
 * the diff against upstream stay as they are. Upstream adds and moves log
 * lines often; redoing the rule is easier than resolving its conflicts.
 * Lines, not tokens: a string containing a console call would be rewritten
 * too (upstream has none), but regex literals with quotes cannot mislead it.
 */
export function stripLogging(source: string): string {
  let out = ''
  let pos = 0
  for (const match of source.matchAll(CONSOLE_CALL)) {
    const start = match.index
    if (start < pos) continue
    const lineStart = source.lastIndexOf('\n', start - 1) + 1
    const before = source.slice(lineStart, start)
    // Line comments and the lines of block comments (JSDoc style).
    if (before.includes('//') || /^\s*\/?\*/.test(before)) continue
    const end = skipNested(source, start + match[0].length - 1, '(', ')')
    const statement = before.trim() === '' && source[end] === ';'
    out += source.slice(pos, start) + (statement ? 'void 0;' : 'void 0')
    pos = statement ? end + 1 : end
  }
  return out + source.slice(pos)
}

/** Applies stripLogging to the package sources in WORKDIR, but not tests. */
export function stripLoggingInWorkdir(options: Options): number {
  const src = path.join(options.root, WORKDIR, 'src')
  let changed = 0
  for (const name of listFiles(src)) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue
    const file = path.join(src, name)
    const source = readFileSync(file, 'utf8')
    const stripped = stripLogging(source)
    if (stripped !== source) {
      writeFileSync(file, stripped)
      changed++
    }
  }
  return changed
}

function sizes(root: string) {
  return patchFiles(root).map((file) => {
    const text = readFileSync(file, 'utf8')
    // Count only the diff, not the description above it.
    const lines = text.slice(text.indexOf('\ndiff --git ')).split('\n')
    const added = lines.filter((l) => /^\+(?!\+\+ )/.test(l)).length
    const removed = lines.filter((l) => /^-(?!-- )/.test(l)).length
    return `  ${path.basename(file)}  +${added} -${removed}`
  })
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const repoAt = args.indexOf('--repo')
  const repo = repoAt === -1 ? undefined : args.splice(repoAt, 2)[1]
  const options: Options = {
    root: path.resolve(import.meta.dirname, '..'),
    repo,
  }
  const [command, value] = args
  try {
    switch (command) {
      case '--check': {
        const differing = check(options)
        if (differing.length > 0) {
          console.error(
            `${TARGET} differs from the pinned commit + ${PATCHES}:\n${differing
              .map((name) => `  ${name}`)
              .join(
                '\n',
              )}\nRun node scripts/vendor-atmosphere.ts to rewrite it.`,
          )
          process.exitCode = 1
        } else {
          console.info(`${TARGET} matches the pinned commit + patches.`)
        }
        break
      }
      case 'edit': {
        const work = edit(options)
        console.info(
          `The series is in ${work} as commits after the "${UPSTREAM_TAG}" tag; change them (git rebase -i ${UPSTREAM_TAG}), then run node scripts/vendor-atmosphere.ts export.`,
        )
        break
      }
      case 'rebase': {
        if (!value) throw new Error('rebase needs the upstream commit')
        if (rebase(options, value)) {
          const commit = exportSeries(options)
          console.info(
            `Rebased onto ${commit}.\n${sizes(options.root).join('\n')}`,
          )
        } else {
          console.error(
            `A patch conflicts. Resolve it in ${path.join(options.root, WORKDIR)} (git status; git add; git rebase --continue, or git rebase --skip to drop a patch upstream now covers), then run node scripts/vendor-atmosphere.ts export.`,
          )
          process.exitCode = 1
        }
        break
      }
      case 'strip-logging': {
        const changed = stripLoggingInWorkdir(options)
        console.info(`Rewrote console calls in ${changed} files of ${WORKDIR}.`)
        break
      }
      case 'export': {
        const commit = exportSeries(options)
        console.info(
          `Exported the series on ${commit}.\n${sizes(options.root).join('\n')}`,
        )
        break
      }
      case undefined: {
        const count = write(options)
        console.info(
          `Wrote ${count} files to ${TARGET}.\n${sizes(options.root).join('\n')}`,
        )
        break
      }
      default:
        throw new Error(`Unknown command ${command}`)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
