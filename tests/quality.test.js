import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analyze.js'
import { historyTracks } from '../ui/history.js'
import { qualityIndex, qualityRows, dependencyGroups } from '../ui/quality.js'

function metrics(files, tests = false) {
  const result = analyze(new Map(Object.entries(files)))
  assert.deepEqual(result.issues, [])
  return qualityIndex(result, [], tests)
}

test('TS decisions include short circuits, non-default cases and only logical assignments', () => {
  const {
    functions: [f],
  } = metrics({
    'test.ts': `function parse(x: number, y: number) {
    let out = 0
    if (x && y || x) out = y
    out += 1
    out ??= x
    switch (x) { case 1: case 2: break; default: break }
    try { return y ? out : 1 } catch { return 0 }
  }`,
  })
  assert.equal(f.span, 8)
  assert.equal(f.complexity, 9)
  assert.deepEqual(
    f.decisions.map((p) => p.kind).sort(),
    ['if', '&&', '||', '??=', 'case', 'case', '?:', 'catch'].sort(),
  )
})
test('JSX, inline scripts and nested callbacks retain their own positions', () => {
  const { functions } = metrics({
    'page.html': '<div>hi</div>\n<script>function f() {\n if (a) a.map(x=>x?1:2)\n}</script>',
    'view.jsx': 'const label = () => <b>if for catch</b>',
  })
  assert.deepEqual(
    functions.map((f) => [f.line, f.endLine, f.complexity]),
    [
      [2, 4, 2],
      [3, 3, 2],
      [1, 1, 1],
    ],
  )
  assert.equal(functions[0].decisions[0].line, 3)
})
test('module-level branches do not leak into methods and anonymous functions', () => {
  const { functions } = metrics({
    'lib.js': `if (true) run()
 class Example {
   go(items) { for (const x of items) while (x.ok) x.next()
     return items.map(item=>item.a ??
       item.b)
   }
 }`,
  })
  assert.deepEqual(
    functions.map((f) => f.complexity),
    [3, 2],
  )
  assert.equal(functions[1].decisions[0].line, 5)
})
test('Python comprehensions, chained booleans, match guards and nested defs', () => {
  const { functions } = metrics({
    'p.py': `async def run(xs):
    def inner(a):
        return 1 if a else 2
    good = [x for x in xs if x and x.ok and x.value]
    match good:
        case [first] if first:
            return inner(first)
        case _:
            return None
`,
  })
  assert.deepEqual(
    functions.map((f) => [f.name, f.complexity, f.span]),
    [
      ['run', 7, 9],
      ['inner', 2, 2],
    ],
  )
  assert.deepEqual(
    functions[0].decisions.map((d) => d.line),
    [4, 4, 4, 4, 6, 6],
  )
})
test('Python counts async loops and handlers separately from lambdas', () => {
  const { functions } = metrics({
    'p.py': `async def task(xs):
    try:
        async for x in xs:
            if x:
                yield lambda: x or 3
    except ValueError:
        pass
    finally:
        pass`,
  })
  assert.deepEqual(
    functions.map((f) => f.complexity),
    [4, 2],
  )
})
test('SCCs keep internal reference sites, reject one-way bridges and respect test scope', () => {
  const files = {
    'a.js': "import './b'; import './b'",
    'b.js': "import './a'; import './c'",
    'c.js': "import './tests/d'",
    'tests/d.js': "import '../c'",
    'loop.js': "import './loop'",
    'leaf.js': "import './a'",
  }
  assert.deepEqual(
    metrics(files).groups.map((g) => g.names),
    [['a.js', 'b.js'], ['loop.js']],
  )
  const { groups } = metrics(files, true)
  assert.deepEqual(
    groups.map((g) => g.refs.length),
    [3, 2, 1],
  )
  assert.ok(groups[0].refs.every((e) => e.line === 1 && e.to !== 'c.js'))
  assert.deepEqual(metrics({ 'a.py': 'import b', 'b.py': 'import a' }).groups[0].names, [
    'a.py',
    'b.py',
  ])
})
test('long chains stay acyclic until connected back to their first file', () => {
  const files = Array.from({ length: 1500 }, (_, i) => ({ name: String(i) }))
  const edges = files.slice(1).map((f, i) => ({ from: String(i), to: f.name }))
  assert.deepEqual(dependencyGroups(files, edges), [])
  edges.push({ from: '1499', to: '0' })
  assert.equal(dependencyGroups(files, edges)[0].names.length, 1500)
})
test('history is counted per current file, follows renames and excludes deleted namesakes', () => {
  const repo = analyze(
    new Map([
      ['new.js', 'function f(x){' + 'if(x) return;'.repeat(10) + '}'],
      ['b.js', 'const b=()=>1'],
    ]),
  )
  const commits = [
    { changes: [{ track: 1, path: 'new.js', after: null }] },
    { changes: [{ track: 2, path: 'old.js', after: 'a' }] },
    { changes: [{ track: 2, path: 'new.js', old: 'old.js', after: 'a' }] },
    { changes: [{ track: 2, path: 'new.js', after: 'b' }] },
  ]
  const tracks = historyTracks(commits)
  const { functions } = qualityIndex({ ...repo, history: { commits } }, tracks, false)
  assert.deepEqual(
    functions.map((f) => f.touches),
    [3, 0],
  )
  assert.equal(qualityRows(functions, 'NEW', 'hot', 'touches').length, 1)
  assert.equal(qualityIndex(repo, [], false).functions[0].touches, null)
  assert.deepEqual(qualityRows(qualityIndex(repo, [], false).functions, '', 'hot', 'touches'), [])
})
test('distribution bins are disjoint and filters preserve the requested sort order', () => {
  const fns = [1, 5, 6, 10, 11, 20, 21].map((complexity, i) => ({
    complexity,
    span: 61 - i,
    file: 'a',
    name: 'n',
  }))
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => qualityRows(fns, '', i, 'span').length),
    [2, 2, 2, 1],
  )
  assert.equal(qualityRows(fns, '', 'long', 'complexity').length, 1)
  assert.equal(qualityRows(fns, '', 'all', 'span')[0].complexity, 1)
})
