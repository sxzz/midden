import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, test } from 'node:test'
import {
  applyPatch,
  check,
  digest,
  edit,
  exportSeries,
  MANIFEST,
  ManifestMismatch,
  MARKER,
  PATCHES,
  rebase,
  status,
  stripLogging,
  TARGET,
  WORKDIR,
  write,
  type Files,
  type Options,
} from './vendor-atmosphere.ts'

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim()

const SOURCE =
  'export const a = 1;\n\nexport const b = 2;\n\nexport const c = 3;\n'

/** Every file below `dir` but `.git`, as the script represents them. */
function readTree(dir: string, prefix = ''): Files {
  const files: Files = new Map()
  for (const entry of readdirSync(path.join(dir, prefix), {
    withFileTypes: true,
  })) {
    const name = path.posix.join(prefix, entry.name)
    if (name === '.git') continue
    if (entry.isDirectory()) {
      for (const [k, v] of readTree(dir, name)) files.set(k, v)
    } else {
      const file = path.join(dir, name)
      files.set(name, {
        data: readFileSync(file),
        executable: (statSync(file).mode & 0o111) !== 0,
      })
    }
  }
  return files
}

describe('vendor-atmosphere', () => {
  let dir: string
  let upstream: string
  let options: Options

  /** Commits `files` (relative to the package) upstream, returns the commit. */
  function commitUpstream(files: Record<string, string>) {
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(upstream, 'packages/atmosphere', name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, contents)
    }
    git(upstream, 'add', '-A')
    git(upstream, 'commit', '-q', '-m', 'change')
    return git(upstream, 'rev-parse', 'HEAD')
  }

  /** `digest()` of the package at upstream's checkout, computed apart. */
  function upstreamDigest() {
    const files = readTree(path.join(upstream, 'packages/atmosphere'))
    files.set('LICENSE', {
      data: readFileSync(path.join(upstream, 'LICENSE.md')),
      executable: false,
    })
    return digest(files)
  }

  function pin(fields: Record<string, string>) {
    const file = path.join(options.root, PATCHES, 'upstream.json')
    const current = existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : {}
    writeFileSync(file, JSON.stringify({ ...current, ...fields }))
  }

  /** Edits the series: one patch changing `b`. */
  function patchB() {
    const work = edit(options)
    const file = path.join(work, 'src/index.ts')
    writeFileSync(file, readFileSync(file, 'utf8').replace('b = 2', 'b = 20'))
    git(work, 'commit', '-qam', 'change b\n\nWhy b changes.')
    return exportSeries(options)
  }

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'midden-vendor-'))
    upstream = path.join(dir, 'fxembed')
    mkdirSync(upstream)
    git(upstream, 'init', '-q')
    writeFileSync(path.join(upstream, 'LICENSE.md'), 'MIT\n')
    writeFileSync(path.join(upstream, 'README.md'), 'not the package\n')
    const first = commitUpstream({
      'package.json': '{}\n',
      'src/index.ts': SOURCE,
    })
    const root = path.join(dir, 'midden')
    mkdirSync(path.join(root, PATCHES), { recursive: true })
    mkdirSync(path.join(root, TARGET, 'node_modules'), { recursive: true })
    writeFileSync(path.join(root, TARGET, 'node_modules/kept'), '')
    options = { root, cacheDir: path.join(dir, 'cache') }
    pin({
      repository: upstream,
      commit: first,
      path: 'packages/atmosphere',
      filesSha256: upstreamDigest(),
    })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const target = (name: string) =>
    readFileSync(path.join(options.root, TARGET, name), 'utf8')

  test('writes the pinned package with LICENSE, keeping node_modules', async () => {
    assert.equal(status(options.root), 'missing')
    assert.equal(await write(options), 4)
    assert.equal(target('src/index.ts'), SOURCE)
    assert.equal(target('LICENSE'), 'MIT\n')
    assert.match(target('UPSTREAM.md'), /do not edit/)
    assert.equal(
      existsSync(path.join(options.root, TARGET, 'README.md')),
      false,
    )
    assert.equal(
      existsSync(path.join(options.root, TARGET, 'node_modules/kept')),
      true,
    )
    assert.equal(status(options.root), 'current')
    assert.deepEqual(await check(options), [])
  })

  test('skips writing while the inputs are unchanged', async () => {
    await write(options)
    writeFileSync(path.join(options.root, TARGET, 'src/index.ts'), 'edited\n')
    assert.equal(await write(options), undefined)
    assert.equal(target('src/index.ts'), 'edited\n')
    assert.equal(await write(options, true), 4)
    assert.equal(target('src/index.ts'), SOURCE)
  })

  test('is stale once a patch changes, and without a marker', async () => {
    await write(options)
    writeFileSync(path.join(options.root, PATCHES, '0001-x.patch'), '')
    assert.equal(status(options.root), 'stale')
    rmSync(path.join(options.root, PATCHES, '0001-x.patch'))
    assert.equal(status(options.root), 'current')
    rmSync(path.join(options.root, TARGET, MARKER))
    // As a fresh checkout: the committed manifest, no sources.
    assert.equal(status(options.root), 'missing')
  })

  test('writes beside a committed manifest only when the patches give it', async () => {
    const manifest = path.join(options.root, TARGET, MANIFEST)
    writeFileSync(manifest, '{}\n')
    assert.equal(await write(options), 4)
    assert.equal(target(MANIFEST), '{}\n')
    // Committed by hand, or left behind by a patch change.
    writeFileSync(manifest, '{"dependencies":{}}\n')
    rmSync(path.join(options.root, TARGET, 'src'), { recursive: true })
    rmSync(path.join(options.root, TARGET, MARKER))
    await assert.rejects(write(options), ManifestMismatch)
    assert.equal(target(MANIFEST), '{"dependencies":{}}\n')
    assert.equal(status(options.root), 'missing')
    assert.equal(await write(options, true, true), 4)
    assert.equal(target(MANIFEST), '{}\n')
    assert.equal(status(options.root), 'current')
  })

  test('export takes the manifest the edited series gives', async () => {
    await write(options)
    const work = edit(options)
    writeFileSync(path.join(work, MANIFEST), '{"name":"patched"}\n')
    git(work, 'commit', '-qam', 'name the package')
    await exportSeries(options)
    assert.equal(target(MANIFEST), '{"name":"patched"}\n')
    rmSync(path.join(options.root, TARGET, MARKER))
    assert.equal(await write(options), 4)
    assert.deepEqual(await check(options), [])
  })

  test('refuses files that do not match the recorded digest', async () => {
    pin({ filesSha256: '0'.repeat(64) })
    await assert.rejects(write(options), /files digest [0-9a-f]{64}, but/)
    assert.equal(existsSync(path.join(options.root, TARGET, 'src')), false)
    assert.throws(() => edit(options), /does not match filesSha256/)
  })

  test('check lists edited, added and missing files', async () => {
    await write(options)
    writeFileSync(path.join(options.root, TARGET, 'src/index.ts'), 'edited\n')
    writeFileSync(path.join(options.root, TARGET, 'extra.ts'), '')
    rmSync(path.join(options.root, TARGET, 'LICENSE'))
    assert.deepEqual(await check(options), [
      'LICENSE',
      'extra.ts',
      'src/index.ts',
    ])
  })

  test('exports an edited series as patches and applies them', async () => {
    await patchB()
    const patches = readdirSync(path.join(options.root, PATCHES)).filter((n) =>
      n.endsWith('.patch'),
    )
    assert.deepEqual(patches, ['0001-change-b.patch'])
    const patch = readFileSync(
      path.join(options.root, PATCHES, patches[0]!),
      'utf8',
    )
    assert.match(patch, /^From 0{40} /)
    assert.match(patch, /Why b changes\./)
    assert.doesNotMatch(patch, /^Date: /m)
    assert.match(target('src/index.ts'), /b = 20/)
    assert.equal(existsSync(path.join(options.root, WORKDIR)), false)
    assert.equal(status(options.root), 'current')
    assert.deepEqual(await check(options), [])
  })

  test('check fails when a patch no longer applies', async () => {
    await patchB()
    const file = path.join(options.root, PATCHES, '0001-change-b.patch')
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        ' export const a = 1;',
        ' export const a = 9;',
      ),
    )
    await assert.rejects(check(options), /0001-change-b\.patch: src\/index\.ts/)
  })

  test('rebases the series onto a newer commit', async () => {
    await patchB()
    const next = commitUpstream({
      'src/index.ts': SOURCE.replace('c = 3', 'c = 30'),
    })
    assert.equal(rebase(options, next), true)
    await exportSeries(options)
    const pinned = JSON.parse(
      readFileSync(path.join(options.root, PATCHES, 'upstream.json'), 'utf8'),
    )
    assert.equal(pinned.commit, next)
    assert.equal(pinned.filesSha256, upstreamDigest())
    assert.match(target('src/index.ts'), /b = 20[\s\S]*c = 30/)
    assert.deepEqual(await check(options), [])
  })

  test('stops on a conflict and exports after it is resolved', async () => {
    await patchB()
    const next = commitUpstream({
      'src/index.ts': SOURCE.replace('b = 2', 'b = 200'),
    })
    assert.equal(rebase(options, next), false)
    await assert.rejects(exportSeries(options), /finish the rebase/)
    const work = path.join(options.root, WORKDIR)
    writeFileSync(
      path.join(work, 'src/index.ts'),
      SOURCE.replace('b = 2', 'b = 201'),
    )
    git(work, 'add', '-A')
    execFileSync('git', ['rebase', '--continue'], {
      cwd: work,
      env: { ...ENV, GIT_EDITOR: 'true' },
      stdio: 'ignore',
    })
    await exportSeries(options)
    assert.match(target('src/index.ts'), /b = 201/)
    assert.deepEqual(await check(options), [])
  })

  describe('from GitHub', () => {
    let server: Server
    let requests: string[]

    beforeEach(async () => {
      requests = []
      server = createServer((request, response) => {
        requests.push(request.url!)
        const match = /^\/owner\/fxembed\/tar\.gz\/([0-9a-f]{40})$/.exec(
          request.url!,
        )
        if (!match) {
          response.writeHead(404).end()
          return
        }
        // As GitHub names it: <repository>-<commit>/ around everything.
        let archive: Buffer
        try {
          archive = execFileSync(
            'git',
            [
              'archive',
              '--format=tar.gz',
              `--prefix=fxembed-${match[1]}/`,
              match[1]!,
            ],
            { cwd: upstream, env: ENV, stdio: ['ignore', 'pipe', 'ignore'] },
          )
        } catch {
          response.writeHead(404).end()
          return
        }
        response.writeHead(200).end(archive)
      })
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      )
      const address = server.address() as { port: number }
      options.codeload = `http://127.0.0.1:${address.port}`
      pin({ repository: 'https://github.com/owner/fxembed.git' })
    })
    afterEach(() => server.close())

    test('downloads the archive once, then uses the cache', async () => {
      await write(options)
      assert.equal(target('src/index.ts'), SOURCE)
      assert.equal(requests.length, 1)
      const cached = readdirSync(options.cacheDir!)
      assert.equal(cached.length, 1)
      assert.match(cached[0]!, /^owner-fxembed-[0-9a-f]{40}\.tar\.gz$/)
      await write(options, true)
      assert.equal(requests.length, 1)
    })

    test('replaces a damaged cached archive', async () => {
      await write(options)
      const [name] = readdirSync(options.cacheDir!)
      writeFileSync(path.join(options.cacheDir!, name!), 'damaged')
      await write(options, true)
      assert.equal(requests.length, 2)
      assert.equal(target('src/index.ts'), SOURCE)
    })

    test('reports a commit GitHub does not have', async () => {
      pin({ commit: 'f'.repeat(40) })
      await assert.rejects(write(options), /Could not download .*HTTP 404/)
      assert.equal(requests.length, 1)
    })
  })

  test('applies patches exactly as git does', () => {
    // Edge cases a hand-written applier can get wrong, made by git itself.
    const repo = path.join(dir, 'cases')
    mkdirSync(repo)
    git(repo, 'init', '-q')
    const put = (name: string, contents: string) => {
      mkdirSync(path.dirname(path.join(repo, name)), { recursive: true })
      writeFileSync(path.join(repo, name), contents)
    }
    const many = Array.from({ length: 40 }, (_, i) => `line ${i}`)
    put('multi.ts', `${many.join('\n')}\n`)
    put('gains-eol.txt', 'a\nb')
    put('loses-eol.txt', 'a\nb\n')
    put('crlf.txt', 'one\r\ntwo\r\n')
    put('removed.ts', 'gone\n')
    put('old-name.ts', `${many.join('\n')}\n`)
    put('empty.txt', '')
    put('latin1.bin.txt', 'café ☃\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'base')
    const base = readTree(repo)

    const changed = many.with(2, 'second').with(30, 'thirtieth')
    put('multi.ts', `${changed.join('\n')}\n`)
    put('gains-eol.txt', 'a\nb\n')
    put('loses-eol.txt', 'a\nc')
    put('crlf.txt', 'one\r\n2\r\n')
    rmSync(path.join(repo, 'removed.ts'))
    rmSync(path.join(repo, 'old-name.ts'))
    put('new/name.ts', `${many.with(39, 'last').join('\n')}\n`)
    put('new/file.ts', 'export {}\n')
    put('new/empty.txt', '')
    put('tool.sh', '#!/bin/sh\n')
    chmodSync(path.join(repo, 'tool.sh'), 0o755)
    chmodSync(path.join(repo, 'empty.txt'), 0o755)
    put('latin1.bin.txt', 'café ☃!\n')
    git(repo, 'add', '-A')
    git(
      repo,
      'commit',
      '-qm',
      'change\n\nQuotes diff --git a/x b/x in the message.',
    )
    const patch = execFileSync(
      'git',
      ['format-patch', '-M', '--stdout', 'HEAD~1'],
      { cwd: repo, env: ENV },
    ).toString('latin1')
    assert.match(patch, /rename from old-name\.ts/)

    applyPatch(base, patch, 'cases')
    assert.deepEqual(
      new Map([...base].toSorted(([a], [b]) => a.localeCompare(b))),
      new Map([...readTree(repo)].toSorted(([a], [b]) => a.localeCompare(b))),
    )
  })

  test('refuses a patch for other contents', () => {
    const files: Files = new Map([
      ['a.ts', { data: Buffer.from('x\ny\n'), executable: false }],
    ])
    const patch = [
      '---',
      'diff --git a/a.ts b/a.ts',
      'index 0000001..0000002 100644',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,2 +1,2 @@',
      ' x',
      '-y',
      '+z',
      '',
    ].join('\n')
    assert.throws(
      () => applyPatch(files, patch, 'p'),
      /a\.ts is not the file the patch was made from/,
    )
    assert.throws(
      () =>
        applyPatch(
          files,
          patch.replace(/^index .*\n/m, '').replace(' x', ' w'),
          'p',
        ),
      /a\.ts does not match the hunk at line 1/,
    )
    applyPatch(files, patch.replace(/^index .*\n/m, ''), 'p')
    assert.equal(files.get('a.ts')!.data.toString(), 'x\nz\n')
  })

  test('strip-logging replaces console calls outside comments', () => {
    const source = [
      "  console.log('a)', { b: `${f(1)})` });",
      '  console.error(',
      "    'multi',",
      '    line',
      '  );',
      '  // console.log(kept)',
      '   * console.warn(kept in JSDoc)',
      "  p.catch(err => console.error('x', err));",
      '  return console.info(x) || y;',
    ].join('\n')
    assert.equal(
      stripLogging(source),
      [
        '  void 0;',
        '  void 0;',
        '  // console.log(kept)',
        '   * console.warn(kept in JSDoc)',
        '  p.catch(err => void 0);',
        '  return void 0 || y;',
      ].join('\n'),
    )
  })
})
