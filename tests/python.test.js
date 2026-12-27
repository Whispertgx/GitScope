import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analyze.js'

function index(entries) {
  const r = analyze(new Map(Object.entries(entries)))
  const defs = new Map()
  for (const f of r.files) {
    for (const fn of f.routines) {
      assert.equal(defs.has(fn.id), false)
      defs.set(fn.id, fn)
    }
  }
  for (const c of [...r.unresolved, ...r.calls]) assert.ok(defs.has(c.from))
  for (const c of r.calls) assert.ok(defs.has(c.to))
  return { ...r, paths: r.calls.map((c) => [defs.get(c.from).name, defs.get(c.to).name]) }
}

test('src layout, re-export and import aliases preserve separate import and call targets', () => {
  const r = index({
    'examples/run.py':
      'from pkg import emit as send\nimport pkg.signal as sig\nimport pkg.signal\nimport numpy as np\ndef main():\n    send(); sig.emit(); pkg.signal.emit(); np.sin(1)',
    'src/pkg/__init__.py': 'from .signal import emit',
    'src/pkg/signal.py': 'def emit(): pass',
  })
  assert.deepEqual(r.issues, [])
  assert.deepEqual(
    r.edges.map((e) => e.to),
    ['src/pkg/__init__.py', 'src/pkg/signal.py', 'src/pkg/signal.py', 'src/pkg/signal.py'],
  )
  assert.equal(r.files[0].imports.at(-1).status, 'external')
  assert.deepEqual(r.paths, Array(3).fill(['main', 'emit']))
  assert.equal(r.unresolved.length, 1)
})

test('parent package imports and namespace packages resolve without running __init__', () => {
  const r = index({
    'pkg/core.py': 'def add(): pass',
    'pkg/inner/worker.py': 'from .. import core\nfrom ..core import add as a\ncore.add(); a()',
    'pkg/inner/__init__.py': 'from .worker import start\nraise Exception("must never run")',
  })
  assert.equal(r.calls.length, 2)
  assert.deepEqual(
    r.edges.map((e) => e.to),
    ['pkg/core.py', 'pkg/core.py', 'pkg/inner/worker.py'],
  )
})
test('class instances, static methods, cls and async methods', () => {
  const r = index({
    'job.py': `class Job:
    def __init__(self):
        self.reset()
    @staticmethod
    def reset(): pass
    @classmethod
    def create(cls):
        return cls()
    async def run(self):
        self.reset()
`,
    'main.py': `from job import Job
async def start():
    j: Job = Job()
    await j.run()
    Job.create()
`,
  })
  assert.deepEqual(r.paths, [
    ['Job.__init__', 'Job.reset'],
    ['Job.create', 'Job.__init__'],
    ['Job.run', 'Job.reset'],
    ['start', 'Job.__init__'],
    ['start', 'Job.run'],
    ['start', 'Job.create'],
  ])
  assert.equal(r.files[1].symbols[0].kind, 'async function')
})
test('closures, recursion, lambdas, comprehensions and shadowed parameters', () => {
  const r = index({
    'a.py': `def tick(): pass
def outer():
    def tick(): tick()
    tick()
def apply(tick): tick()
def f(): return [tick() for tick in xs]
run = lambda: tick()
run()
`,
  })
  assert.deepEqual(r.paths, [
    ['tick', 'tick'],
    ['outer', 'tick'],
    ['run', 'tick'],
    ['顶层', 'run'],
  ])
  assert.equal(r.calls[0].from, r.calls[1].to)
  assert.notEqual(r.calls[0].from, r.calls[2].to)
  assert.equal(r.unresolved.length, 2)
})
test('uses one-based UTF-16 columns even with CJK, emoji and multiple calls on a line', () => {
  const line = '标题 = "🌿"; 运行(); 运行()'
  const r = index({ '例子.py': 'def 运行(): pass\n' + line })
  assert.deepEqual(
    r.calls.map((c) => [c.line, c.column]),
    [
      [2, line.indexOf('运行') + 1],
      [2, line.lastIndexOf('运行') + 1],
    ],
  )
})
test('ambiguous modules, missing relatives, cycles and variable rewrites are not guessed', () => {
  const r = index({
    'src/util.py': 'def go(): pass',
    'util.py': 'def go(): pass',
    'pkg/a.py': 'from .b import run',
    'pkg/b.py': 'from .a import run',
    'pkg/c.py':
      'from .missing import f\nfrom util import go\nfrom .a import run\ndef tick(): pass\nx=tick\nx=unknown\nx(); f(); go(); run()',
  })
  assert.deepEqual(
    r.files.at(-1).imports.map((i) => i.status),
    ['missing', 'ambiguous', 'local'],
  )
  assert.equal(r.issues.length, 2)
  assert.equal(r.unresolved.length, 4)
  assert.equal(r.calls.length, 0)
})
test('mixed projects tolerate syntax errors and keep JS and Python scopes separate', () => {
  const r = index({
    'bad.py': '# bad\ndef (',
    'test_unit.py': 'def task(): pass\ntask()',
    'unit_test.py': 'task()',
    'ok.js': 'function task(){};task()',
    'ok.py': '# task()\nprint("task()")',
  })
  assert.deepEqual(
    r.issues.map((i) => [i.file, i.line]),
    [['bad.py', 2]],
  )
  assert.deepEqual(
    r.files.filter((f) => f.test).map((f) => f.name),
    ['test_unit.py', 'unit_test.py'],
  )
  assert.equal(r.calls.length, 2)
  assert.equal(r.unresolved.length, 2)
})
