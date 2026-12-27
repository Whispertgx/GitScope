import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scan } from '../src/repository.js'
import { depthOf } from '../src/history.js'
import { historyTracks, compareRange, lineChanges, compactRows } from '../ui/history.js'

function fixture(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'gs-history-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=local@example.org',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8', stdio: 'pipe' },
    ).trim()
  const write = (file, src) => writeFileSync(path.join(cwd, file), src)
  const commit = (message) => {
    git('add', '.')
    git('commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-qb', 'main')
  write('app.js', 'const a = 1\n')
  const root = commit('init')
  return { cwd, git, write, commit, root }
}
test('NUL-safe paths, pure rename, edits, deletion and reuse of a filename', (t) => {
  const { cwd, git, write, commit } = fixture(t)
  const name = '行\n名\t一.js'
  git('mv', 'app.js', name)
  commit('rename')
  write(name, 'const a = 1\nconst b = 2\n')
  commit('edit')
  git('rm', name)
  commit('delete')
  write(name, 'const other = 9\n')
  commit('recreate')
  const { commits } = scan(cwd).history
  assert.deepEqual(
    commits.map((c) => c.changes[0].status),
    ['A', 'R', 'M', 'D', 'A'],
  )
  assert.deepEqual(
    historyTracks(commits).map((t) => [t.indices.length, t.path, t.deleted]),
    [
      [4, name, true],
      [1, name, false],
    ],
  )
  const [rename] = compareRange(commits, 0, 2)
  assert.deepEqual([rename.old, rename.path, rename.status], ['app.js', name, 'R'])
  assert.deepEqual(compareRange(commits, -1, 3), [])
  assert.deepEqual(
    compareRange(commits, 2, 4).map((c) => c.status),
    ['D', 'A'],
  )
})
test('a bounded history keeps the true baseline and ignores uncommitted edits', (t) => {
  const { cwd, write, commit, root } = fixture(t)
  write('app.js', 'const x = 1\nconst b = 2\n')
  commit('two lines')
  write('app.js', '// uncommitted')
  const { commits, versions, truncated } = scan(cwd, { history: 1 }).history
  assert.equal(truncated, true)
  assert.equal(commits[0].parent, root)
  const [file] = commits[0].changes
  assert.deepEqual([file.add, file.del], [2, 1])
  assert.equal(versions[file.before], 'const a = 1\n')
  assert.equal(versions[file.after], 'const x = 1\nconst b = 2\n')
})
test('merge appears once and is compared with its first parent', (t) => {
  const { cwd, git, write, commit } = fixture(t)
  git('switch', '-qc', 'topic')
  write('feature.js', 'foo()\n')
  commit('topic')
  git('switch', '-q', 'main')
  write('main.js', 'main()\n')
  const parent = commit('main')
  git('merge', '--no-ff', '-qm', 'integrate', 'topic')
  const { commits } = scan(cwd).history
  assert.deepEqual(
    commits.map((c) => c.title),
    ['init', 'main', 'integrate'],
  )
  assert.equal(commits[2].merge, true)
  assert.equal(commits[2].parent, parent)
  assert.deepEqual(
    commits[2].changes.map((f) => f.path),
    ['feature.js'],
  )
})
test('reverts and empty commits stay on the timeline without creating net changes', (t) => {
  const { cwd, git, write, commit } = fixture(t)
  write('app.js', 'const b = 2\n')
  commit('edit')
  write('app.js', 'const a = 1\n')
  commit('revert')
  git('commit', '--allow-empty', '-qm', 'empty')
  const { commits } = scan(cwd).history
  assert.equal(commits.length, 4)
  assert.equal(commits[3].changes.length, 0)
  assert.deepEqual(compareRange(commits, 0, 3), [])
})
test('binary and non-source changes retain metadata without leaking blob bytes', (t) => {
  const { cwd, write, commit } = fixture(t)
  write('binary.js', 'a\0sentinel')
  write('.env', 'private-value')
  write('huge.js', 'X'.repeat(512 * 1024 + 1))
  commit('more')
  const h = scan(cwd).history
  assert.equal(h.commits[1].changes.find((c) => c.path === 'binary.js').binary, true)
  assert.equal(h.omitted, 1)
  assert.doesNotMatch(JSON.stringify(h), /sentinel|private-value|local@example/)
})
test('shallow boundary is not counted as a root addition', (t) => {
  const { cwd, write, commit, git } = fixture(t)
  write('next.js', 'x()')
  commit('second')
  git('clone', '-q', '--depth=1', 'file://' + cwd, path.join(cwd, 'copy'))
  const h = scan(path.join(cwd, 'copy')).history
  assert.equal(h.shallow, true)
  assert.equal(h.commits[0].boundary, true)
  assert.equal(h.commits[0].changes.length, 0)
})
test('line edits reproduce both sides, including blank lines and EOF changes', () => {
  for (const [a, b] of [
    ['', ''],
    ['a\n', 'a'],
    ['\n', 'a\nb\n'],
    ['x\na\nb\nc\nz', 'x\nb\nd\nz'],
    ['a\nb\na', 'a\n\nb\na'],
  ]) {
    const { rows } = lineChanges(a, b)
    assert.equal(
      rows
        .filter((r) => r.op !== '+')
        .map((r) => r.line)
        .join(''),
      a,
    )
    assert.equal(
      rows
        .filter((r) => r.op !== '-')
        .map((r) => r.line)
        .join(''),
      b,
    )
  }
  const prev = 'same\n'.repeat(20)
  assert.equal(compactRows(lineChanges(prev + 'a', prev + 'b').rows)[0].skip, 17)
  assert.equal(lineChanges('a\n'.repeat(1400), 'z\n'.repeat(1400)).coarse, true)
})
test('history flags validate bounds and the zero mode excludes previous content', (t) => {
  const { cwd, write, commit } = fixture(t)
  write('app.js', 'let x=1')
  commit('change')
  for (const v of [undefined, -1, '2.5', '', 501]) assert.throws(() => depthOf(v))
  assert.equal(depthOf('500'), 500)
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
  execFileSync(process.execPath, [cli, '--history', '0', '.'], { cwd })
  const report = readFileSync(path.join(cwd, 'dist/index.html'), 'utf8')
  assert.match(report, /"history":null/)
  assert.doesNotMatch(report, /const a = 1/)
})

test('a subdirectory uses the same repository-relative names in the map and history', (t) => {
  const { cwd, git, write, commit } = fixture(t)
  const folder = path.join(cwd, 'lib')
  mkdirSync(folder)
  write('lib/helpers.js', 'export const counter = 1\n')
  commit('nested')
  git('config', 'diff.relative', 'true')
  const result = scan(folder)
  assert.deepEqual(result.files.map((f) => f.name).sort(), ['app.js', 'lib/helpers.js'])
  assert.equal(result.history.commits.at(-1).changes[0].path, 'lib/helpers.js')
})
