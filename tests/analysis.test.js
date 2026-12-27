import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analyze.js'

const inspect = (files) => analyze(new Map(Object.entries(files)))

test('resolves imports, exports, folder indexes and TS source substitutions', () => {
  const result = inspect({
    'src/app.ts': [
      "import type { Item } from './types.js'",
      "export * from '../lib'",
      "const load=()=>import('./widget?raw')",
      "require('../lib')",
      "import 'external'",
    ].join('\n'),
    'src/types.ts': 'export interface Item {}',
    'lib/index.cjs': '',
    'src/widget.tsx': 'export const View = () => <div/>',
  })
  assert.deepEqual(
    result.edges.map((e) => [e.kind, e.to, e.line]),
    [
      ['import type', 'src/types.ts', 1],
      ['export', 'lib/index.cjs', 2],
      ['import()', 'src/widget.tsx', 3],
      ['require', 'lib/index.cjs', 4],
    ],
  )
  assert.deepEqual(
    result.files.flatMap((f) => f.symbols.map((s) => s.name)),
    ['load', 'Item', 'View'],
  )
  assert.deepEqual(result.issues, [])
})

test('tracks worker and inline script lines without matching comments or data', () => {
  const result = inspect({
    'index.html': [
      '<!-- <script src="fake.js"></script> -->',
      '<link rel="stylesheet" href="style.css">',
      '<script type="application/json">{}</script>',
      '<script src="app.js"></script>',
      '<script type="module">',
      'new Worker("engine.js")',
      '</script>',
    ].join('\n'),
    'style.css': '',
    'app.js': "// require('fake')\nnew SharedWorker(new URL('./engine.js',import.meta.url))",
    'engine.js': "\nimportScripts('a.js','b.js')",
    'a.js': '',
    'b.js': '',
  })
  assert.deepEqual(
    result.edges.map((e) => [e.kind, e.line]),
    [
      ['stylesheet', 2],
      ['script', 4],
      ['Worker', 6],
      ['SharedWorker', 2],
      ['importScripts', 2],
      ['importScripts', 2],
    ],
  )
  assert.deepEqual(result.issues, [])
})

test('preserves cycles and repeated references, reports broken files separately', () => {
  const result = inspect({
    'a.js': "import './b.js'\nimport('./b.js')\nimport(runtime)\nimport './missing'",
    'b.js': "import './a.js'",
    'bad.js': 'const =',
  })
  assert.deepEqual(
    result.edges.map((e) => e.to),
    ['b.js', 'b.js', 'a.js'],
  )
  assert.equal(result.files[0].dynamic, 1)
  assert.deepEqual(
    result.issues.map((i) => [i.file, i.line]),
    [
      ['a.js', 4],
      ['bad.js', 1],
    ],
  )
})
