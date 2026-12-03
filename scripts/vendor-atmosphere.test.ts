import assert from 'node:assert/strict'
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
import { afterEach, beforeEach, describe, test } from 'node:test'
import {
  check,
  edit,
  exportSeries,
  PATCHES,
  rebase,
  stripLogging,
  TARGET,
  WORKDIR,
  write,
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
    const first = commitUpstream({
      'package.json': '{}\n',
      'src/index.ts': SOURCE,
    })
    const root = path.join(dir, 'midden')
    mkdirSync(path.join(root, PATCHES), { recursive: true })
    mkdirSync(path.join(root, TARGET, 'node_modules'), { recursive: true })
    writeFileSync(path.join(root, TARGET, 'node_modules/kept'), '')
    writeFileSync(
      path.join(root, PATCHES, 'upstream.json'),
      JSON.stringify({
        repository: upstream,
        commit: first,
        path: 'packages/atmosphere',
      }),
    )
    options = { root }
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const target = (name: string) =>
    readFileSync(path.join(options.root, TARGET, name), 'utf8')

  test('writes the pinned package with LICENSE, keeping node_modules', () => {
    write(options)
    assert.equal(target('src/index.ts'), SOURCE)
    assert.equal(target('LICENSE'), 'MIT\n')
    assert.match(target('UPSTREAM.md'), /do not edit/)
    assert.equal(
      existsSync(path.join(options.root, TARGET, 'node_modules/kept')),
      true,
    )
    assert.deepEqual(check(options), [])
  })

  test('exports an edited series as patches and applies them', () => {
    patchB()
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
    assert.deepEqual(check(options), [])
  })

  test('check lists edited, added and missing files', () => {
    write(options)
    writeFileSync(path.join(options.root, TARGET, 'src/index.ts'), 'edited\n')
    writeFileSync(path.join(options.root, TARGET, 'extra.ts'), '')
    rmSync(path.join(options.root, TARGET, 'LICENSE'))
    assert.deepEqual(check(options), ['LICENSE', 'extra.ts', 'src/index.ts'])
  })

  test('rebases the series onto a newer commit', () => {
    patchB()
    const next = commitUpstream({
      'src/index.ts': SOURCE.replace('c = 3', 'c = 30'),
    })
    assert.equal(rebase(options, next), true)
    exportSeries(options)
    assert.equal(
      JSON.parse(
        readFileSync(path.join(options.root, PATCHES, 'upstream.json'), 'utf8'),
      ).commit,
      next,
    )
    assert.match(target('src/index.ts'), /b = 20[\s\S]*c = 30/)
    assert.deepEqual(check(options), [])
  })

  test('stops on a conflict and exports after it is resolved', () => {
    patchB()
    const next = commitUpstream({
      'src/index.ts': SOURCE.replace('b = 2', 'b = 200'),
    })
    assert.equal(rebase(options, next), false)
    assert.throws(() => exportSeries(options), /finish the rebase/)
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
    exportSeries(options)
    assert.match(target('src/index.ts'), /b = 201/)
    assert.deepEqual(check(options), [])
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
