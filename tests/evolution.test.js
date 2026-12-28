import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { scan } from '../src/repository.js'
import { indexEvolution } from '../src/evolution.js'
import { graphAt, graphChanges, graphStats, repositoryStats, versionText } from '../ui/evolution.js'
import { compareRange } from '../ui/history.js'
import { dependencyGroups } from '../ui/quality.js'

function project(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gs-evo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8' },
    ).trim()
  git('init', '-q')
  function commit(files) {
    for (const [name, text] of Object.entries(files)) {
      if (text === null) {
        git('rm', '-q', name)
        continue
      }
      const file = path.join(dir, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    git('add', '.')
    git('commit', '-qm', 'snapshot')
    return git('rev-parse', 'HEAD')
  }
  return { dir, commit }
}

function changes(repo, a, b, tests = true) {
  return graphChanges(
    graphAt(repo, a),
    graphAt(repo, b),
    compareRange(repo.history.commits, a, b),
    tests,
  )
}

test('re-resolves unchanged imports when a preferred target appears and disappears', (t) => {
  const { dir, commit } = project(t)
  const first = commit({ 'app.js': "import './lib'", 'lib/index.js': 'export const a=1' })
  commit({ 'lib.js': 'export const a=2' })
  commit({ 'lib.js': null })
  const r = scan(dir)
  assert.equal(graphAt(r, 0).rev, first)
  assert.deepEqual(
    [0, 1, 2].map((i) => graphAt(r, i).edges[0].to),
    ['lib/index.js', 'lib.js', 'lib/index.js'],
  )
  assert.deepEqual(
    changes(r, 0, 1)
      .map((c) => c.kind)
      .sort(),
    ['added', 'removed'],
  )
  assert.deepEqual(changes(r, 0, 2), [])
})

test('renamed modules keep identity, source and old line numbers', (t) => {
  const { dir, commit } = project(t)
  commit({ 'app.js': "import './lib.js'", 'lib.js': 'export const tag="old"' })
  commit({
    'app.js': "\nimport './moved.js'",
    'lib.js': null,
    'moved.js': 'export const tag="old"',
  })
  const r = scan(dir)
  const [change] = changes(r, 0, 1)
  assert.equal(change.kind, 'renamed')
  assert.deepEqual(change.old.lines, [1])
  assert.deepEqual(change.now.lines, [2])
  const g = graphAt(r, 0)
  assert.equal(
    versionText(
      r,
      g.files.find((f) => f.name === 'lib.js'),
    ),
    'export const tag="old"',
  )
  assert.equal(
    versionText(
      r,
      g.files.find((f) => f.name === 'app.js'),
    ),
    "import './lib.js'",
  )
})

test('a deleted and re-created name yields two dependencies, not a rename', (t) => {
  const { dir, commit } = project(t)
  commit({ 'app.js': "import './lib.js'", 'lib.js': '// first' })
  commit({ 'lib.js': null })
  commit({ 'lib.js': '// unrelated' })
  const r = scan(dir)
  assert.equal(graphAt(r, 1).issues, 1)
  assert.deepEqual(
    changes(r, 0, 2)
      .map((c) => c.kind)
      .sort(),
    ['added', 'removed'],
  )
})

test('Python import items share an edge, keep repeated lines and resolve packages per revision', (t) => {
  const { dir, commit } = project(t)
  commit({ 'app.py': 'from pkg import a,b', 'pkg/__init__.py': 'a,b=1,2' })
  commit({ 'app.py': 'from pkg import a' })
  commit({ 'pkg/a.py': 'raise RuntimeError("never execute")' })
  const r = scan(dir)
  const [change] = changes(r, 0, 1)
  assert.equal(change.kind, 'count')
  assert.equal(change.delta, -1)
  assert.deepEqual(change.old.lines, [1, 1])
  assert.equal(graphAt(r, 2).edges[0].to, 'pkg/a.py')
  assert.equal(graphAt(r, 1).edges[0].to, 'pkg/__init__.py')
})

test('a bounded window preserves unchanged files and shares graphs across documentation edits', (t) => {
  const { dir, commit } = project(t)
  commit({ 'stable.ts': 'export const sample=1' })
  const rev = commit({ 'mod.ts': "export * from './stable'" })
  commit({ 'README.md': 'documentation' })
  commit({ 'mod.ts': '// removed dependency' })
  const r = scan(dir, { history: 3 })
  assert.equal(r.history.truncated, true)
  assert.equal(graphAt(r, 0).rev, rev)
  assert.equal(graphAt(r, 0).edges[0].to, 'stable.ts')
  assert.equal(r.history.frames[0].graph, r.history.frames[1].graph)
  assert.equal(changes(r, 1, 2)[0].kind, 'removed')
  assert.equal(scan(dir, { history: 0 }).history, null)
})

test('keeps zero-file commits distinct from missing or over-budget historical versions', (t) => {
  const { dir, commit } = project(t)
  commit({ 'README.md': 'first' })
  commit({ 'old.js': 'x'.repeat(524289) })
  commit({ 'old.js': 'ok()' })
  const r = scan(dir)
  assert.equal(graphAt(r, 0).files.length, 0)
  assert.equal(graphAt(r, 1), null)
  assert.match(r.history.frames[1].gap, /未完整/)
  assert.equal(graphAt(r, 2).files.length, 1)
  indexEvolution(r.history, r, [{ name: 'old.js', id: 'test' }], 0)
  assert.match(r.history.frames[0].gap, /上限/)
  assert.equal(graphAt(r, 2).rev, r.rev)
})

test('a source moved across excluded directories follows the snapshot scope', (t) => {
  const { dir, commit } = project(t)
  commit({ 'app.js': "import './lib'", 'lib.js': '// moved' })
  commit({ 'lib.js': null, 'vendor/lib.js': '// moved' })
  const r = scan(dir)
  assert.equal(graphAt(r, 0).edges.length, 1)
  assert.equal(graphAt(r, 1).files.length, 1)
  assert.equal(changes(r, 0, 1)[0].kind, 'removed')
})

test('script references and tests use the same rules in archived and current trees', (t) => {
  const { dir, commit } = project(t)
  commit({
    'index.html': '<script src="./app.js"></script>',
    'app.js': "import './tests/sample.js'",
    'tests/sample.js': "import '../app.js'",
  })
  commit({ 'app.js': '// no imports' })
  const r = scan(dir)
  const g = graphAt(r, 0)
  const stats = graphStats(g, true, dependencyGroups)
  assert.equal(stats.cycles, 1)
  assert.equal(stats.cross, 2)
  assert.equal(stats.pairs, 3)
  assert.equal(stats.central[0].count, 2)
  assert.equal(graphStats(g, false, dependencyGroups).pairs, 1)
  assert.equal(changes(r, 0, 1).length, 1)
  assert.equal(changes(r, 0, 1, false).length, 0)
})

test('comparison counts directed file pairs, isolated files and distinct incoming files', (t) => {
  const { dir, commit } = project(t)
  commit({
    'a.js': "import './b.js';import './b.js'",
    'b.js': "import './a.js'",
    'c.js': 'unused()',
    'test/d.js': "import '../b.js'",
  })
  const r = scan(dir)
  const s = repositoryStats(r, true, dependencyGroups)
  assert.deepEqual(
    [s.files, s.sites, s.pairs, s.isolated, s.cycles, s.perFile],
    [4, 4, 3, 1, 1, 0.75],
  )
  assert.deepEqual(s.central[0], { name: 'b.js', count: 2 })
  assert.equal(repositoryStats(r, false, dependencyGroups).perFile, 0.67)
})

test('an all-test repository has no average out-degree after excluding tests', (t) => {
  const { dir, commit } = project(t)
  commit({ 'spec/test.js': 'function run(){}' })
  const r = scan(dir)
  assert.equal(repositoryStats(r, false, dependencyGroups).perFile, null)
  assert.equal(repositoryStats(r, true, dependencyGroups).functions, 1)
  assert.equal(r.history.frames.length, 1)
})

test('historical Python imports include nested scopes and match the full analyzer', (t) => {
  const { dir, commit } = project(t)
  commit({ 'a.py': 'def go():\n    from b import x\nimport b', 'b.py': 'x=1' })
  const original = scan(dir, { history: 0 })
  commit({ 'a.py': '# changed' })
  const past = graphAt(scan(dir), 0)
  const sorted = (edges) =>
    edges.map(({ from, to, line, column, kind }) => [from, to, line, column, kind]).sort()
  assert.deepEqual(sorted(past.edges), sorted(original.edges))
  assert.equal(past.edges.length, 2)
})

test('a missing interpreter for deleted Python sources does not block the current JS map', (t) => {
  const { dir, commit } = project(t)
  commit({ 'main.js': '// ok', 'old.py': 'pass' })
  commit({ 'old.py': null })
  const previous = process.env.GITSCOPE_PYTHON
  try {
    process.env.GITSCOPE_PYTHON = path.join(dir, 'absent')
    const r = scan(dir)
    assert.match(r.history.frames[0].gap, /Python/)
    assert.equal(graphAt(r, 1).files[0].name, 'main.js')
  } finally {
    if (previous === undefined) delete process.env.GITSCOPE_PYTHON
    else process.env.GITSCOPE_PYTHON = previous
  }
})
