// Atmosphere (FxEmbed's `packages/atmosphere`) is kept as upstream plus a
// patch series: `third_party/atmosphere-patches/upstream.json` pins the
// commit and the digest of the package's files there, and the `*.patch`
// files beside it are applied in name order. The result is not in git: this
// script writes it to `third_party/atmosphere` (git-ignored), except its
// `package.json`, which is committed so that `pnpm install` resolves the
// package and the lockfile without the sources (Renovate runs it without
// this script). Writing checks that the committed manifest is what the
// patches give; `export` and `rebase` update it. See the README beside the
// patches.
//
//   node scripts/vendor-atmosphere.ts            write third_party/atmosphere (no-op when current)
//   node scripts/vendor-atmosphere.ts --force    write it even when current
//   node scripts/vendor-atmosphere.ts --update-manifest
//                                                 write it and take the manifest the patches give
//   node scripts/vendor-atmosphere.ts status     fail unless it is current (the root build)
//   node scripts/vendor-atmosphere.ts prepare    build it when current, else say how (pnpm's prepare)
//   node scripts/vendor-atmosphere.ts --check    apply the series to the pinned archive and
//                                                 compare with third_party/atmosphere
//   node scripts/vendor-atmosphere.ts rebase <commit>
//                                                 move the series onto another upstream commit
//   node scripts/vendor-atmosphere.ts edit       check the series out to change it
//   node scripts/vendor-atmosphere.ts export     write the changed series back, then the copy
//   node scripts/vendor-atmosphere.ts strip-logging
//                                                 redo the no-logging patch in the checked-out series
//
// Writing needs neither git nor a clone: the pinned commit comes as GitHub's
// archive (cached per commit), and the patches are applied here, so the
// image's build stage (Alpine, no git) runs it too. `--repo <path>` takes the
// archive from a local FxEmbed clone instead (`git archive`), e.g. offline.
// `rebase`, `edit` and `export` work in a git repository and need git.
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { gunzipSync } from 'node:zlib'

export interface Upstream {
  repository: string
  commit: string
  path: string
  /** `digest()` of the package's files at `commit`, LICENSE included. */
  filesSha256: string
}

export interface Options {
  /** The midden checkout. */
  root: string
  /** A local FxEmbed clone (archive, `edit`) or URL (`edit`) to use instead. */
  repo?: string
  /** Where downloaded archives are kept; default `~/.cache/midden`. */
  cacheDir?: string
  /** Base URL of GitHub's archive service, replaced in tests. */
  codeload?: string
}

/** A file of the package: its bytes and whether it is executable. */
export interface File {
  data: Buffer
  executable: boolean
}
export type Files = Map<string, File>

export const PATCHES = 'third_party/atmosphere-patches'
export const TARGET = 'third_party/atmosphere'
/** Where `rebase` and `edit` leave the series for `export` (git-ignored). */
export const WORKDIR = '.local/atmosphere-patches'
/** In TARGET: the inputs it was written from (see `inputsKey`). */
export const MARKER = '.vendored'
const RUN = 'node scripts/vendor-atmosphere.ts'
/** The one generated file in git (see the top of this file). */
export const MANIFEST = 'package.json'
/** Left alone in the target: the build output and installed packages. */
const KEEP = new Set(['node_modules', 'dist'])
const UPSTREAM_TAG = 'upstream'
const TRAILER = 'Upstream-Commit'
const GITHUB = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/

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

function git(cwd: string, args: string[], input?: string): string {
  return gitBuffer(cwd, args, input).toString('utf8').trim()
}

function gitBuffer(cwd: string, args: string[], input?: string): Buffer {
  return execFileSync('git', args, {
    cwd,
    input,
    env: { ...process.env, ...GIT_ENV },
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 512 * 1024 * 1024,
  })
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

const sha256 = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex')

/**
 * The digest recorded in upstream.json: sha256 of a `sha256sum`-like listing,
 * one `<mode> <sha256> <path>\n` line per file in path order, mode 644 or 755.
 * It covers contents, names and the executable bit, not how they were
 * packed, so GitHub may re-compress its archives without breaking it.
 */
export function digest(files: Files): string {
  const listing = [...files.keys()]
    .toSorted()
    .map((name) => {
      const file = files.get(name)!
      return `${file.executable ? '755' : '644'} ${sha256(file.data)} ${name}\n`
    })
    .join('')
  return sha256(listing)
}

/** The inputs of the written copy: pin, patches and this script. */
export function inputsKey(root: string): string {
  const hash = createHash('sha256')
  for (const file of [
    import.meta.filename,
    path.join(root, PATCHES, 'upstream.json'),
    ...patchFiles(root),
  ]) {
    const data = readFileSync(file)
    hash.update(`${path.basename(file)} ${data.length}\n`).update(data)
  }
  return hash.digest('hex')
}

// --- tar ------------------------------------------------------------------

interface TarEntry {
  name: string
  /** '0' file, '5' directory, '2' symlink, '1' hard link, ... */
  type: string
  mode: number
  data: Buffer
}

/** `key=value` records of a pax extended header. */
function paxRecords(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {}
  let i = 0
  while (i < data.length) {
    const space = data.indexOf(0x20, i)
    const length = Number(data.toString('utf8', i, space))
    if (space === -1 || !length) break
    const record = data.toString('utf8', space + 1, i + length - 1)
    const eq = record.indexOf('=')
    records[record.slice(0, eq)] = record.slice(eq + 1)
    i += length
  }
  return records
}

/** The entries of a ustar archive with pax or GNU long names, as git writes. */
export function* readTar(tar: Buffer): Generator<TarEntry> {
  let offset = 0
  let pax: Record<string, string> = {}
  let longName: string | undefined
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) return
    const field = (start: number, length: number) => {
      const raw = header.subarray(start, start + length)
      const end = raw.indexOf(0)
      return raw.toString('utf8', 0, end === -1 ? length : end)
    }
    const size = pax.size
      ? Number(pax.size)
      : Number.parseInt(field(124, 12).trim() || '0', 8)
    const type = header[156] === 0 ? '0' : String.fromCodePoint(header[156]!)
    const data = tar.subarray(offset + 512, offset + 512 + size)
    if (data.length < size) throw new Error('Truncated archive')
    offset += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      pax = paxRecords(data)
      continue
    }
    if (type === 'g') continue
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0+$/, '')
      continue
    }
    const prefix = field(257, 5) === 'ustar' ? field(345, 155) : ''
    const name =
      pax.path ??
      longName ??
      (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
    yield { name, type, mode: Number.parseInt(field(100, 8) || '0', 8), data }
    pax = {}
    longName = undefined
  }
}

/**
 * The files of an archive whose entries sit below one top directory, named
 * by `rename` (undefined leaves an entry out). Directories are implied;
 * links are refused, since nothing upstream has them and copying one could
 * point outside the package.
 */
export function filesFromTar(
  tar: Buffer,
  rename: (name: string) => string | undefined,
): Files {
  const files: Files = new Map()
  for (const entry of readTar(tar)) {
    const name = rename(entry.name.slice(entry.name.indexOf('/') + 1))
    if (name === undefined || entry.type === '5') continue
    if (entry.type !== '0' && entry.type !== '7')
      throw new Error(
        `${entry.name}: unsupported archive entry type ${entry.type}`,
      )
    if (name.split('/').some((part) => part === '..' || part === ''))
      throw new Error(`${entry.name}: unsafe path`)
    files.set(name, {
      data: Buffer.from(entry.data),
      executable: (entry.mode & 0o111) !== 0,
    })
  }
  return files
}

/** The package as `snapshot` lays it out: its directory, LICENSE.md as LICENSE. */
function packageFromRepoArchive(tar: Buffer, upstream: Upstream): Files {
  const prefix = `${upstream.path}/`
  const files = filesFromTar(tar, (name) => {
    if (name === 'LICENSE.md') return 'LICENSE'
    if (name.startsWith(prefix)) return name.slice(prefix.length)
  })
  if (!files.has('LICENSE') || !files.has('package.json'))
    throw new Error(`The archive of ${upstream.commit} has no ${upstream.path}`)
  return files
}

// --- fetching -------------------------------------------------------------

export function defaultCacheDir() {
  if (process.env.MIDDEN_CACHE_DIR) return process.env.MIDDEN_CACHE_DIR
  const base = process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache')
  return path.join(base, 'midden')
}

async function download(url: string): Promise<Buffer> {
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      lastError = error
      // Not found will not change; anything else may be the network.
      if (error instanceof Error && error.message === 'HTTP 404') break
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000))
    }
  }
  const reason = lastError instanceof Error ? lastError.message : lastError
  throw new Error(
    `Could not download ${url} (${reason}). Offline, pass --repo <a local FxEmbed clone>.`,
  )
}

/**
 * The package's files at the pinned commit, checked against
 * `upstream.filesSha256`. GitHub archives are kept in the cache directory
 * once they check out, so later runs (other worktrees too) work offline.
 */
export async function fetchUpstream(options: Options): Promise<Files> {
  const upstream = readUpstream(options.root)
  const source = options.repo ?? upstream.repository
  const verify = (files: Files, from: string) => {
    const actual = digest(files)
    if (actual !== upstream.filesSha256)
      throw new Error(
        `${upstream.path} at ${upstream.commit} from ${from} has files digest ${actual}, but upstream.json records ${upstream.filesSha256}`,
      )
    return files
  }

  const github = GITHUB.exec(source)
  if (!github) {
    if (!existsSync(source) || !statSync(source).isDirectory())
      throw new Error(
        `${source}: neither a GitHub repository nor a local clone`,
      )
    const tar = gitBuffer(source, [
      'archive',
      '--format=tar',
      '--prefix=src/',
      upstream.commit,
      upstream.path,
      'LICENSE.md',
    ])
    return verify(packageFromRepoArchive(tar, upstream), source)
  }

  const [, owner, repo] = github
  const url = `${options.codeload ?? 'https://codeload.github.com'}/${owner}/${repo}/tar.gz/${upstream.commit}`
  const cacheDir = options.cacheDir ?? defaultCacheDir()
  const cached = path.join(
    cacheDir,
    `${owner}-${repo}-${upstream.commit}.tar.gz`,
  )
  if (existsSync(cached)) {
    try {
      return verify(
        packageFromRepoArchive(gunzipSync(readFileSync(cached)), upstream),
        cached,
      )
    } catch {
      // A damaged or foreign file: fetch it again below.
      rmSync(cached, { force: true })
    }
  }
  const archive = await download(url)
  const files = verify(
    packageFromRepoArchive(gunzipSync(archive), upstream),
    url,
  )
  mkdirSync(cacheDir, { recursive: true })
  const partial = `${cached}.${process.pid}.tmp`
  writeFileSync(partial, archive)
  renameSync(partial, cached)
  return files
}

// --- patches --------------------------------------------------------------

/** The id git gives these bytes as a blob, which patches' `index` lines abbreviate. */
function blobId(data: Buffer) {
  return createHash('sha1')
    .update(`blob ${data.length}\0`)
    .update(data)
    .digest('hex')
}

interface Hunk {
  oldStart: number
  oldLines: string[]
  newLines: string[]
  oldNoEol: boolean
  newNoEol: boolean
}

function splitLines(text: string) {
  const eol = text.endsWith('\n')
  const body = eol ? text.slice(0, -1) : text
  return { lines: body === '' && !eol ? [] : body.split('\n'), eol }
}

function diffPath(value: string, side: 'a' | 'b'): string | undefined {
  const name = value.replace(/\t$/, '')
  if (name === '/dev/null') return undefined
  if (name.startsWith('"'))
    throw new Error(`Quoted paths are not supported: ${name}`)
  if (!name.startsWith(`${side}/`)) throw new Error(`Unexpected path ${name}`)
  return name.slice(2)
}

/**
 * Applies one `git format-patch` file to `files` in place. Stricter than
 * `git apply`: every hunk must match exactly where it says (no offsets, no
 * fuzz), and each file's result must have the blob id its `index` line
 * names, so a series that applies here gives exactly what `git am` gives.
 * Text is handled as latin1, which maps bytes one to one.
 */
export function applyPatch(files: Files, patch: string, label: string) {
  const lines = patch.split('\n')
  // Diffs start after the `---` line closing the message, so a message
  // quoting a diff cannot be mistaken for one.
  let i = Math.max(0, lines.indexOf('---'))
  while (i < lines.length && !lines[i]!.startsWith('diff --git ')) i++
  if (i >= lines.length) throw new Error(`${label}: no diff`)

  while (i < lines.length) {
    const header = lines[i]!
    if (!header.startsWith('diff --git ')) {
      // The end: blank lines, or a signature after `-- `.
      if (header === '-- ') break
      if (header === '') {
        i++
        continue
      }
      throw new Error(`${label}: unexpected line ${i + 1}: ${header}`)
    }
    // `diff --git a/<path> b/<path>` names the file when there are no
    // `---`/`+++` lines (an empty new file, a mode change). Renames have
    // two names, which their `rename` lines give.
    const both = header.slice('diff --git '.length)
    const half = (both.length - 1) / 2
    let oldPath: string | undefined
    let newPath: string | undefined
    if (
      Number.isInteger(half) &&
      both.startsWith('a/') &&
      both.slice(2, half) === both.slice(half + 3)
    )
      oldPath = newPath = both.slice(2, half)
    let created = false
    let deleted = false
    let newMode: string | undefined
    let index: { from: string; to: string } | undefined
    i++
    for (; i < lines.length; i++) {
      const line = lines[i]!
      if (line.startsWith('diff --git ') || line.startsWith('@@ ')) break
      const [, key, value] =
        /^(new file mode|deleted file mode|old mode|new mode|index|similarity index|rename from|rename to|---|\+\+\+) (.*)$/.exec(
          line,
        ) ?? []
      switch (key) {
        case 'new file mode': {
          created = true
          newMode = value

          break
        }
        case 'deleted file mode': {
          deleted = true
          break
        }
        case 'new mode': {
          newMode = value
          break
        }
        case 'index': {
          const match = /^([0-9a-f]+)\.\.([0-9a-f]+)(?: (\d+))?$/.exec(value!)
          if (!match) throw new Error(`${label}: bad index line ${line}`)
          index = { from: match[1]!, to: match[2]! }
          newMode ??= match[3]

          break
        }
        case 'rename from': {
          oldPath = value
          break
        }
        case 'rename to': {
          newPath = value
          break
        }
        case '---': {
          oldPath = diffPath(value!, 'a')
          break
        }
        case '+++': {
          newPath = diffPath(value!, 'b')
          break
        }
        default:
          if (key !== 'old mode' && key !== 'similarity index')
            throw new Error(`${label}: unsupported diff line ${line}`)
      }
    }
    if (created) oldPath = undefined
    if (deleted) newPath = undefined
    if (oldPath === undefined && newPath === undefined)
      throw new Error(`${label}: no file in ${header}`)

    const hunks: Hunk[] = []
    while (i < lines.length && lines[i]!.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[i]!)
      if (!match) throw new Error(`${label}: bad hunk header ${lines[i]}`)
      const oldCount = match[2] === undefined ? 1 : Number(match[2])
      const newCount = match[3] === undefined ? 1 : Number(match[3])
      const hunk: Hunk = {
        oldStart: Number(match[1]),
        oldLines: [],
        newLines: [],
        oldNoEol: false,
        newNoEol: false,
      }
      let last = ''
      const noEol = () => {
        if (last !== '+') hunk.oldNoEol = true
        if (last !== '-') hunk.newNoEol = true
      }
      i++
      while (
        hunk.oldLines.length < oldCount ||
        hunk.newLines.length < newCount
      ) {
        const line = lines[i++]
        if (line === undefined) throw new Error(`${label}: truncated hunk`)
        // An empty line is empty context whose space an editor dropped.
        const kind = line[0] ?? ' '
        const text = line.slice(1)
        switch (kind) {
          case ' ': {
            hunk.oldLines.push(text)
            hunk.newLines.push(text)

            break
          }
          case '-': {
            hunk.oldLines.push(text)
            break
          }
          case '+': {
            hunk.newLines.push(text)
            break
          }
          case '\\': {
            noEol()
            continue

            break
          }
          default:
            throw new Error(`${label}: bad hunk line ${line}`)
        }
        last = kind
      }
      if (
        hunk.oldLines.length !== oldCount ||
        hunk.newLines.length !== newCount
      )
        throw new Error(`${label}: hunk longer than its header says`)
      if (lines[i]?.startsWith('\\')) {
        noEol()
        i++
      }
      hunks.push(hunk)
    }

    const name = newPath ?? oldPath!
    const before = oldPath === undefined ? undefined : files.get(oldPath)
    if (oldPath !== undefined && !before)
      throw new Error(`${label}: ${oldPath} does not exist`)
    if (newPath !== undefined && newPath !== oldPath && files.has(newPath))
      throw new Error(`${label}: ${newPath} already exists`)
    if (before && index && !blobId(before.data).startsWith(index.from))
      throw new Error(
        `${label}: ${oldPath} is not the file the patch was made from`,
      )

    const { lines: source, eol } = splitLines(
      before ? before.data.toString('latin1') : '',
    )
    const out: string[] = []
    let cursor = 0
    let eolOut = eol
    for (const hunk of hunks) {
      // A hunk with no old lines inserts after line oldStart.
      const start =
        hunk.oldLines.length === 0 ? hunk.oldStart : hunk.oldStart - 1
      const end = start + hunk.oldLines.length
      const atEnd = end === source.length
      const matches =
        start >= cursor &&
        end <= source.length &&
        hunk.oldLines.every((line, k) => source[start + k] === line) &&
        (hunk.oldLines.length === 0 || !atEnd || hunk.oldNoEol === !eol)
      if (!matches)
        throw new Error(
          `${label}: ${name} does not match the hunk at line ${hunk.oldStart}`,
        )
      out.push(...source.slice(cursor, start), ...hunk.newLines)
      cursor = end
      if (atEnd) eolOut = !hunk.newNoEol
    }
    out.push(...source.slice(cursor))
    const result = Buffer.from(
      out.join('\n') + (eolOut && out.length > 0 ? '\n' : ''),
      'latin1',
    )

    if (oldPath !== undefined) files.delete(oldPath)
    if (newPath === undefined) {
      if (result.length > 0)
        throw new Error(`${label}: ${oldPath} is deleted but not emptied`)
      continue
    }
    if (index && !blobId(result).startsWith(index.to))
      throw new Error(
        `${label}: ${newPath} does not come out as the patch made it`,
      )
    files.set(newPath, {
      data: result,
      executable: newMode
        ? newMode === '100755'
        : (before?.executable ?? false),
    })
  }
}

// --- writing --------------------------------------------------------------

function upstreamNote(upstream: Upstream) {
  return `# Atmosphere

FxEmbed's \`${upstream.path}\` at
${upstream.repository.replace(/\.git$/, '')}/tree/${upstream.commit}/${upstream.path}
with the patches in \`${PATCHES}\` applied. MIT, see LICENSE.

Written by \`scripts/vendor-atmosphere.ts\` and not kept in git: do not edit
these files, change the patches instead (see \`${PATCHES}/README.md\`).
`
}

/** The tree pin + patches give. Throws when a patch does not apply. */
export async function generate(options: Options): Promise<Files> {
  const files = await fetchUpstream(options)
  for (const file of patchFiles(options.root))
    applyPatch(files, readFileSync(file, 'latin1'), path.basename(file))
  files.set('UPSTREAM.md', {
    data: Buffer.from(upstreamNote(readUpstream(options.root))),
    executable: false,
  })
  return files
}

/** Every file below `dir` but the KEEP directories and MARKER at its top. */
function listFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const name = path.posix.join(prefix, entry.name)
      if (!prefix && (KEEP.has(entry.name) || entry.name === MARKER)) return []
      return entry.isDirectory() ? listFiles(dir, name) : [name]
    })
    .toSorted()
}

export type Status = 'current' | 'missing' | 'stale'

/** Whether TARGET was written from the current pin, patches and script. */
export function status(root: string): Status {
  const marker = path.join(root, TARGET, MARKER)
  if (!existsSync(marker)) return 'missing'
  return readFileSync(marker, 'utf8').trim() === inputsKey(root)
    ? 'current'
    : 'stale'
}

export class ManifestMismatch extends Error {}

/**
 * Replaces the copy with pin + patches, unless it was written from the same
 * inputs already. The marker goes last, so an interrupted run is redone.
 * The committed manifest must already be what the patches give (pnpm has
 * installed from it), unless `updateManifest`, which takes the new one.
 */
export async function write(
  options: Options,
  force = false,
  updateManifest = false,
): Promise<number | undefined> {
  if (!force && status(options.root) === 'current') return undefined
  const files = await generate(options)
  const target = path.join(options.root, TARGET)
  const manifest = path.join(target, MANIFEST)
  const expected = files.get(MANIFEST)?.data
  if (
    !updateManifest &&
    existsSync(manifest) &&
    (!expected || !readFileSync(manifest).equals(expected))
  )
    throw new ManifestMismatch(
      `${TARGET}/${MANIFEST} (committed) is not what the patches give. Run\n  ${RUN} --update-manifest\nand commit it with the patches.`,
    )
  mkdirSync(target, { recursive: true })
  // The manifest is overwritten below, never left missing from the checkout.
  for (const name of readdirSync(target))
    if (!KEEP.has(name) && name !== MANIFEST)
      rmSync(path.join(target, name), { recursive: true })
  for (const [name, file] of files) {
    const out = path.join(target, name)
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, file.data)
    if (file.executable) chmodSync(out, 0o755)
  }
  writeFileSync(path.join(target, MARKER), `${inputsKey(options.root)}\n`)
  return files.size
}

/**
 * Applies the series to the pinned archive (throwing where it does not) and
 * lists the files where TARGET differs from the result, e.g. edited by hand.
 */
export async function check(options: Options): Promise<string[]> {
  const files = await generate(options)
  const target = path.join(options.root, TARGET)
  const present = listFiles(target)
  const differing = present.filter((name) => {
    const expected = files.get(name)
    return (
      !expected || !expected.data.equals(readFileSync(path.join(target, name)))
    )
  })
  const missing = [...files.keys()].filter((name) => !present.includes(name))
  return [...differing, ...missing].toSorted()
}

// --- editing the series (git) ---------------------------------------------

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
  const indexFile = path.join(work, '.git', 'snapshot-index')
  const withIndex = (args: string[]) =>
    execFileSync('git', args, {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, ...GIT_ENV, GIT_INDEX_FILE: indexFile },
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  withIndex(['read-tree', `${commit}:${upstream.path}`])
  const license = git(work, ['rev-parse', `${commit}:LICENSE.md`])
  withIndex([
    'update-index',
    '--add',
    '--cacheinfo',
    `100644,${license},LICENSE`,
  ])
  const tree = withIndex(['write-tree'])
  rmSync(indexFile)
  const message = `Atmosphere at FxEmbed ${commit.slice(0, 12)}\n\n${TRAILER}: ${commit}\n`
  return git(
    work,
    ['commit-tree', tree, ...(parent ? ['-p', parent] : [])],
    message,
  )
}

/** `digest()` of a snapshot commit in `work`. */
function snapshotDigest(work: string, commit: string) {
  return digest(
    filesFromTar(
      gitBuffer(work, ['archive', '--format=tar', '--prefix=src/', commit]),
      (name) => name,
    ),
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
  if (snapshotDigest(work, base) !== upstream.filesSha256)
    throw new Error(
      `${upstream.path} at ${upstream.commit} does not match filesSha256 in upstream.json`,
    )
  git(work, ['tag', UPSTREAM_TAG, base])
  git(work, ['reset', '--quiet', '--hard', base])
  const patches = patchFiles(options.root)
  if (patches.length > 0)
    git(work, ['am', '--quiet', '--3way', '--whitespace=nowarn', ...patches])
  return { upstream, base }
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

/**
 * Writes WORKDIR's series, upstream commit and its files digest back, then
 * the copy, which fetches the commit's archive as every install will.
 */
export async function exportSeries(options: Options) {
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
  const filesSha256 = snapshotDigest(work, UPSTREAM_TAG)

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
  writeUpstream(options.root, {
    ...readUpstream(options.root),
    commit,
    filesSha256,
  })
  await write(options, true, true)
  rmSync(work, { recursive: true, force: true })
  return commit
}

// --- no-logging rule ------------------------------------------------------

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

function notCurrent(state: Status) {
  return state === 'missing'
    ? `the sources of ${TARGET} are not written. They are generated, not in git: run\n  ${RUN}\n(once per checkout, and after the patches change; see CONTRIBUTING.md).`
    : `${TARGET} is out of date with ${PATCHES}. Run\n  ${RUN}\nto rewrite it.`
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const repoAt = args.indexOf('--repo')
  const repo = repoAt === -1 ? undefined : args.splice(repoAt, 2)[1]
  const forceAt = args.indexOf('--force')
  if (forceAt !== -1) args.splice(forceAt, 1)
  const updateAt = args.indexOf('--update-manifest')
  if (updateAt !== -1) args.splice(updateAt, 1)
  const options: Options = {
    root: path.resolve(import.meta.dirname, '..'),
    repo,
  }
  const [command, value] = args
  try {
    switch (command) {
      case 'status': {
        const state = status(options.root)
        if (state !== 'current') {
          console.error(`Cannot build Atmosphere: ${notCurrent(state)}`)
          process.exitCode = 1
        }
        break
      }
      case 'prepare': {
        // Installing needs only the committed manifest; the build needs the
        // sources, so without them it is left for later, with the reason.
        const state = status(options.root)
        if (state === 'current')
          execFileSync('pnpm', ['--filter', '@fxembed/atmosphere', 'build'], {
            cwd: options.root,
            stdio: 'inherit',
          })
        else console.warn(`Not building Atmosphere: ${notCurrent(state)}`)
        break
      }
      case '--check': {
        const differing = await check(options)
        if (differing.length > 0) {
          console.error(
            `The series applies, but ${TARGET} differs from the result:\n${differing
              .map((name) => `  ${name}`)
              .join('\n')}\nRun ${RUN} --force to rewrite it.`,
          )
          process.exitCode = 1
        } else {
          console.info(
            `The series applies to the pinned archive and ${TARGET} matches.`,
          )
        }
        break
      }
      case 'edit': {
        const work = edit(options)
        console.info(
          `The series is in ${work} as commits after the "${UPSTREAM_TAG}" tag; change them (git rebase -i ${UPSTREAM_TAG}), then run ${RUN} export.`,
        )
        break
      }
      case 'rebase': {
        if (!value) throw new Error('rebase needs the upstream commit')
        if (rebase(options, value)) {
          const commit = await exportSeries(options)
          console.info(
            `Rebased onto ${commit}.\n${sizes(options.root).join('\n')}`,
          )
        } else {
          console.error(
            `A patch conflicts. Resolve it in ${path.join(options.root, WORKDIR)} (git status; git add; git rebase --continue, or git rebase --skip to drop a patch upstream now covers), then run ${RUN} export.`,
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
        const commit = await exportSeries(options)
        console.info(
          `Exported the series on ${commit}.\n${sizes(options.root).join('\n')}`,
        )
        break
      }
      case undefined: {
        const count = await write(
          options,
          forceAt !== -1 || updateAt !== -1,
          updateAt !== -1,
        )
        console.info(
          count === undefined
            ? `${TARGET} is current.`
            : `Wrote ${count} files to ${TARGET}.\n${sizes(options.root).join('\n')}`,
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
