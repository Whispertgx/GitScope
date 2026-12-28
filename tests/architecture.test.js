import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analyze.js'
import {
  architectureModel,
  architectureLayout,
  foldersOf,
  graphBounds,
  orientLayout,
  linkCurve,
  neighborhood,
  routeModel,
  canvasGesture,
} from '../ui/architecture.js'
import { dependencyGroups } from '../ui/quality.js'
import { impactGraph, impactPath, traceImpact } from '../ui/impact.js'

function fixture() {
  return analyze(
    new Map([
      ['src/pkg/a.js', "import './b.js';import './b.js'"],
      ['src/pkg/b.js', "import '../c.js'"],
      ['src/c.js', "import './pkg/a.js'"],
      ['main.js', "import './src/pkg/a.js';import './src/pkg/b.js'"],
      ['tests/check.js', "import '../main.js'"],
      ['tools/a.js', 'export const unused = true'],
    ]),
  )
}
function layout(model) {
  return architectureLayout(
    model,
    dependencyGroups(
      [...model.nodes.keys()].map((name) => ({ name })),
      model.links,
    ),
  )
}
test('every reference site appears exactly once at every expansion depth', () => {
  const repo = fixture()
  for (const expanded of [
    [],
    ['src/'],
    ['src/', 'src/pkg/'],
    ['tests/', 'src/', 'src/pkg/', 'tools/'],
  ]) {
    const m = architectureModel(repo, new Set(expanded), true)
    const refs = [
      ...m.links.flatMap((l) => l.sites),
      ...[...m.nodes.values()].flatMap((n) => n.internal),
    ]
    assert.equal(refs.length, repo.edges.length)
    assert.deepEqual(new Set(refs), new Set(repo.edges))
    assert.equal(m.owners.size, 6)
    assert.ok(m.owners.has('tools/a.js'))
  }
})
test('tests are removed before aggregation, including links in both directions', () => {
  const repo = fixture()
  repo.edges.push({ from: 'main.js', to: 'tests/check.js', line: 1 })
  const m = architectureModel(repo, new Set(), false)
  assert.deepEqual([...m.nodes.keys()], ['src/', 'main.js', 'tools/'])
  assert.equal(m.nodes.get('src/').internal.length, 4)
  assert.equal(m.links.length, 1)
  assert.deepEqual(m.links[0].sites.map((e) => e.to).sort(), ['src/pkg/a.js', 'src/pkg/b.js'])
})
test('duplicate leaf names, unicode and nested folders preserve full path identity', () => {
  assert.deepEqual(foldersOf('源码/图 表/主.js'), ['源码/', '源码/图 表/'])
  const repo = fixture()
  const m = architectureModel(repo, new Set(['src/', 'src/pkg/', 'tools/']), true)
  assert.ok(m.nodes.has('tools/a.js') && m.nodes.has('src/pkg/a.js'))
  assert.equal(m.links.find((e) => e.from === 'src/pkg/a.js').sites.length, 2)
})
test('neighborhood includes only immediate consumers and dependencies', () => {
  const m = architectureModel(fixture(), new Set(), true)
  assert.deepEqual([...neighborhood(m, 'main.js').nodes.keys()], ['src/', 'main.js', 'tests/'])
  assert.equal(neighborhood(m, 'tools/').nodes.size, 1)
  assert.equal(neighborhood(m, 'src/').links.length, 1)
})
test('cyclic nodes share a rank and all rectangles fit without overlap', () => {
  const repo = fixture()
  const m = architectureModel(repo, new Set(['src/', 'src/pkg/']), true)
  const points = layout(m)
  assert.deepEqual(points, layout(m))
  assert.equal(points.get('src/c.js').x, points.get('src/pkg/a.js').x)
  assert.ok(points.get('main.js').x < points.get('src/c.js').x)
  for (const { positions } of [orientLayout(points, 1200, 400), orientLayout(points, 320, 700)]) {
    const box = graphBounds(positions)
    for (const a of positions.values()) {
      assert.ok(
        a.x >= box.x &&
          a.y >= box.y &&
          a.x + 190 <= box.x + box.width &&
          a.y + 66 <= box.y + box.height,
      )
      for (const b of positions.values())
        if (a !== b) assert.ok(Math.abs(a.x - b.x) >= 190 || Math.abs(a.y - b.y) >= 66)
    }
  }
})
test('an empty view and 1500 disconnected files produce finite bounds', () => {
  for (const n of [0, 1500]) {
    const files = Array.from({ length: n }, (_, i) => ({ name: i + '.js' }))
    const points = layout(architectureModel({ files, edges: [] }, new Set(), true))
    assert.equal(new Set([...points.values()].map((p) => p.x + ',' + p.y)).size, n)
    assert.ok(Object.values(graphBounds(points)).every(Number.isFinite))
  }
})
test('call route keeps same-file steps, duplicate sites and original edge direction', () => {
  const repo = analyze(
    new Map([['x.js', 'function f(){} function g(){f();f()} function h(){g()}']]),
  )
  const g = impactGraph(repo, 'function')
  const id = (name) => [...g.nodes.values()].find((n) => n.name === name).id
  const path = impactPath(traceImpact(g, [id('f')]).reached, id('h'))
  const m = routeModel(path, new Map(repo.files.map((f) => [f.name, f])))
  assert.equal(m.nodes.size, 3)
  assert.deepEqual(
    m.links.map((l) => [l.from, l.to, l.sites.length]),
    [
      [id('g'), id('f'), 2],
      [id('h'), id('g'), 1],
    ],
  )
})
test('badges on long links avoid the intervening file and separate destinations', () => {
  const start = { x: 0, y: 110 }
  const up = linkCurve(start, { x: 548, y: 0 }),
    flat = linkCurve(start, { x: 548, y: 110 })
  assert.ok(up.y > 66 && up.y < 110)
  assert.ok(flat.y > 176)
  for (const p of [
    up,
    flat,
    linkCurve(start, { x: 0, y: 0 }),
    linkCurve(start, { x: 0, y: 248 }, true),
  ]) {
    assert.ok(Number.isFinite(p.x + p.y))
    assert.doesNotMatch(p.d, /NaN|undefined/)
  }
})
function gestures() {
  const events = []
  const canvas = {
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
    setPointerCapture() {},
    hasPointerCapture() {
      return true
    },
  }
  const handler = canvasGesture(canvas, {
    zoom: (...args) => events.push(['zoom', ...args]),
    shift: (...args) => events.push(['shift', ...args]),
    translate: (...args) => events.push(['move', ...args]),
    begin: () => ({ x: 0, y: 0 }),
    clear: () => events.push(['clear']),
  })
  function point(type, id, x, y, card) {
    canvas['onpointer' + type]({
      pointerId: id,
      button: 0,
      clientX: x,
      clientY: y,
      target: { closest: () => (card ? { getAttribute: () => card } : null) },
    })
  }
  return { canvas, events, handler, point }
}
test('drag threshold separates clicks, file moves and canvas panning', () => {
  const { events, point, handler } = gestures()
  point('down', 1, 120, 60, 'src/')
  point('move', 1, 122, 61)
  assert.equal(handler.dragged(), false)
  point('move', 1, 145, 95)
  assert.equal(handler.dragged(), true)
  point('up', 1, 145, 95)
  point('move', 1, 150, 100)
  point('down', 1, 120, 90)
  point('move', 1, 110, 100)
  assert.deepEqual(events, [
    ['move', 'src/', { x: 0, y: 0 }, 25, 35],
    ['move', undefined, { x: 0, y: 0 }, -10, 10],
  ])
})
test('pinch zoom uses the local midpoint and cancellation stops motion', () => {
  const { events, point } = gestures()
  point('down', 1, 110, 60)
  point('down', 2, 130, 60)
  point('move', 2, 150, 60)
  point('cancel', 2, 150, 60)
  point('move', 1, 120, 60)
  assert.deepEqual(events, [
    ['zoom', 2, 20, 10],
    ['shift', 10, 0],
  ])
})
