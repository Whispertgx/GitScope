import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analyze.js'
import { historyTracks, compareRange } from '../ui/history.js'
import {
  impactGraph,
  traceImpact,
  impactPath,
  projectChanges,
  filterImpact,
  impactReport,
} from '../ui/impact.js'

function sample() {
  return analyze(
    new Map([
      ['base.ts', 'export function run(){ return 1 }'],
      ['left.ts', "import {run} from './base'\nexport function left(){run();run()}"],
      ['right.ts', "import {run} from './base'\nexport function right(){run()}"],
      [
        'tests/main.ts',
        "import {left} from '../left'\nimport {right} from '../right'\nexport function check(){left();right()}\ncheck()",
      ],
      ['same.ts', 'function run(){}\nrun()'],
    ]),
  )
}
const byName = (graph, name) => [...graph.nodes.values()].find((n) => n.name === name).id

test('one result per consumer with switchable shortest paths through a diamond', () => {
  const graph = impactGraph(sample(), 'file')
  const { results, reached } = traceImpact(graph, ['base.ts'])
  assert.deepEqual(
    results.map((n) => [n.file, n.depth]),
    [
      ['left.ts', 1],
      ['right.ts', 1],
      ['tests/main.ts', 2],
    ],
  )
  const last = results.at(-1)
  assert.equal(last.parents.length, 2)
  for (const [i, expected] of ['left.ts', 'right.ts'].entries()) {
    const path = impactPath(reached, last.id, new Map([[last.id, i]]))
    assert.deepEqual(
      path.map((p) => p.node.file),
      ['base.ts', expected, 'tests/main.ts'],
    )
    assert.equal(path.at(-1).via.sites[0].line, i + 1)
  }
})

test('calls keep all sites, top-level callers and file-scoped identity', () => {
  const graph = impactGraph(sample(), 'function')
  const trace = traceImpact(graph, [byName(graph, 'run')])
  assert.deepEqual(
    trace.results.map((n) => n.name),
    ['left', 'right', 'check', '顶层'],
  )
  assert.deepEqual(
    trace.results[0].parents[0].sites.map((s) => [s.line, s.column]),
    [
      [2, 24],
      [2, 30],
    ],
  )
  assert.equal(trace.results.at(-1).depth, 3)
  assert.equal(trace.results[0].complexity, 1)
})

test('Python re-exports give different file and call distances', () => {
  const repo = analyze(
    new Map([
      ['pkg/__init__.py', 'from .math import mean'],
      ['pkg/math.py', 'def mean(): return 0'],
      ['test_example.py', 'from pkg import mean\ndef test_it():\n    mean()'],
    ]),
  )
  const graph = impactGraph(repo, 'function')
  const files = traceImpact(impactGraph(repo, 'file'), ['pkg/math.py'])
  assert.equal(files.results.find((r) => r.file === 'test_example.py').depth, 2)
  const [caller] = traceImpact(graph, [byName(graph, 'mean')]).results
  assert.deepEqual([caller.depth, caller.test, caller.parents[0].sites[0].line], [1, true, 3])
})

test('cycles, self calls and longer detours leave minimum distances intact', () => {
  const repo = analyze(
    new Map([['loop.js', 'function a(){a();c()} function b(){a()} function c(){b();a()}']]),
  )
  const graph = impactGraph(repo, 'function')
  const trace = traceImpact(graph, [byName(graph, 'a')])
  assert.deepEqual(
    trace.results.map((n) => [n.name, n.depth, n.parents.length]),
    [
      ['b', 1, 1],
      ['c', 1, 1],
    ],
  )
  assert.deepEqual(trace.roots[0].parents, [])
})

test('multi-source searches seed all changed files before expanding the first one', () => {
  const graph = impactGraph(sample(), 'file')
  const trace = traceImpact(graph, ['base.ts', 'left.ts', 'left.ts', 'unknown'])
  assert.equal(trace.roots.length, 2)
  const row = trace.results.find((n) => n.file === 'tests/main.ts')
  assert.equal(row.depth, 1)
  assert.deepEqual(
    row.parents.map((p) => p.id),
    ['left.ts'],
  )
  assert.deepEqual(traceImpact(graph, []).results, [])
  assert.deepEqual(traceImpact(graph, ['same.ts']).results, [])
})

test('projection follows later renames and excludes deleted namesakes and unindexed files', () => {
  const commits = [
    {
      changes: [
        { track: 1, path: 'old.js', after: 'a' },
        { track: 2, path: 'gone.js', after: 'b' },
        { track: 3, path: 'notes.md', after: 'c' },
      ],
    },
    {
      changes: [
        { track: 1, old: 'old.js', path: 'new.js', before: 'a', after: 'a' },
        { track: 2, path: 'gone.js', before: 'b', after: null },
      ],
    },
    { changes: [{ track: 4, path: 'gone.js', after: 'other' }] },
  ]
  const files = new Set(['new.js', 'gone.js'])
  const projected = projectChanges(compareRange(commits, -1, 0), historyTracks(commits), files)
  assert.deepEqual(projected.mapped, [{ path: 'old.js', current: 'new.js' }])
  assert.deepEqual(
    projected.skipped.map((f) => f.reason),
    ['已删除', '当前未索引'],
  )
  assert.deepEqual(
    projectChanges(compareRange(commits, 0, 1), historyTracks(commits), files).mapped,
    [{ path: 'new.js', current: 'new.js' }],
  )
})

test('depth, tests and search affect only the result list, export preserves paths without source', () => {
  const repo = { ...sample(), name: 'demo', rev: 'rev' }
  const g = impactGraph(repo, 'function')
  const trace = traceImpact(g, [byName(g, 'run')])
  assert.deepEqual(
    filterImpact(trace.results, 'tests', 2, 'MAIN.TS').map((n) => n.name),
    ['check'],
  )
  assert.equal(filterImpact(trace.results, 'direct', 0, '').length, 2)
  assert.equal(filterImpact(trace.results, 'indirect', 1, '').length, 0)
  const report = JSON.parse(JSON.stringify(impactReport(repo, g, trace, null)))
  assert.deepEqual(report.testFiles, ['tests/main.ts'])
  assert.equal(report.results.length, 4)
  assert.equal(report.results[2].parents.length, 2)
  assert.doesNotMatch(JSON.stringify(report), /export function/)
})

test('an unresolved call cannot invent a route by name', () => {
  const repo = analyze(
    new Map([
      ['one.js', 'function run(){}'],
      ['two.js', 'function caller(x){x.run()}'],
    ]),
  )
  const g = impactGraph(repo, 'function')
  assert.equal(traceImpact(g, [byName(g, 'run')]).results.length, 0)
})

test('long chains use iterative traversal and path reconstruction', () => {
  const files = Array.from({ length: 12000 }, (_, i) => ({ name: String(i) }))
  const edges = files.slice(1).map((f, i) => ({ from: f.name, to: String(i), line: 1 }))
  const { reached } = traceImpact(impactGraph({ files, edges }, 'file'), ['0'])
  assert.equal(impactPath(reached, '11999').length, 12000)
})
