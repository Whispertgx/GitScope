import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../src/analyze.js'

function graph(files) {
  const { files: entries, calls, unresolved, issues } = analyze(new Map(Object.entries(files)))
  assert.deepEqual(issues, [])
  const functions = new Map(entries.flatMap((f) => f.routines.map((fn) => [fn.id, fn])))
  for (const c of calls) assert.ok(functions.has(c.from) && functions.has(c.to))
  const paths = calls.map((c) => [functions.get(c.from).name, functions.get(c.to).name])
  return { paths, calls, unresolved, functions }
}
test('lexical scope, parameter shadowing and recursion keep distinct targets', () => {
  const r = graph({
    'x.js': `function paint(){}
function view(){function paint(){} paint()}
function use(paint){paint()}
function recurse(){recurse()}
paint();paint()`,
  })
  assert.deepEqual(r.paths, [
    ['view', 'paint'],
    ['recurse', 'recurse'],
    ['顶层', 'paint'],
    ['顶层', 'paint'],
  ])
  assert.deepEqual(
    r.calls.map((c) => r.functions.get(c.to).line),
    [2, 4, 1, 1],
  )
  assert.deepEqual(
    r.calls.slice(-2).map((c) => c.column),
    [1, 9],
  )
  assert.equal(r.unresolved.length, 1)
})
test('named re-exports, namespaces and default imports cross TS module boundaries', () => {
  const r = graph({
    'main.ts':
      "import * as lib from './lib.js'; import {render as draw} from './api'; import start from './lib'; function run(){lib.paint?.(); draw(); start()}",
    'api.ts': "export {paint as render} from './lib'",
    'lib.ts': 'export const paint=()=>{}; export default function begin(){}',
  })
  assert.deepEqual(r.paths, [
    ['run', 'paint'],
    ['run', 'paint'],
    ['run', 'begin'],
  ])
})
test('class methods resolve by receiver, static context and new instance', () => {
  const r = graph({
    'lib.js': `export class A{ constructor(){this.step()} step(){} static step(){} static go(){this.step()} }`,
    'main.js':
      "import {A as Task} from './lib'; function run(){const a=new Task();a.step();Task.go();other.step()}",
  })
  assert.deepEqual(r.paths, [
    ['A.constructor', 'A.step'],
    ['A.go', 'A.step'],
    ['run', 'A.constructor'],
    ['run', 'A.step'],
    ['run', 'A.go'],
  ])
  assert.notEqual(r.calls[0].to, r.calls[1].to)
  assert.equal(r.unresolved.length, 1)
})
test('CommonJS object, destructuring, alias, method and optional call', () => {
  const r = graph({
    'main.cjs': "const {go: run}=require('./api'); const task=run; task?.()",
    'api.cjs': 'const api={work(){}, go(){this.work()}}; module.exports=api',
  })
  assert.deepEqual(r.paths, [
    ['顶层', 'api.go'],
    ['api.go', 'api.work'],
  ])
})
test('anonymous callbacks own their calls, passing a reference does not invoke it', () => {
  const r = graph({
    'a.js': 'function act(){} function f(){ items.map(()=>act());items.map(act) }',
  })
  assert.deepEqual(r.paths, [['map · 匿名', 'act']])
  assert.equal(r.unresolved.length, 2)
})
test('conditional mutation, type-only imports, cyclic re-exports and dynamic dispatch stay unlinked', () => {
  const r = graph({
    'a.ts': "export {f} from './b'; export function typed(){}",
    'b.ts': "export {f} from './a'",
    'main.ts':
      "import { f, type typed } from './a';let x=()=>1;x=()=>2;x();f();typed(); const o={m(){}};o[key]()",
  })
  assert.equal(r.calls.length, 0)
  assert.equal(r.unresolved.length, 4)
})
test('inline scripts retain their original line and column, including duplicate function names', () => {
  const r = graph({
    'a.html':
      '<script>function x(){} x()</script><script>function x(){} x()</script>\n<script>\nfunction go(){}\ngo()</script>',
  })
  assert.deepEqual(
    r.calls.map((c) => [c.line, c.column]),
    [
      [1, 24],
      [1, 59],
      [4, 1],
    ],
  )
  assert.notEqual(r.calls[0].to, r.calls[1].to)
})

test('separate script blocks never reuse the id of an omitted top-level node', () => {
  const r = graph({
    'page.html': '<script>function unused(){}</script><script>function ok(){} ok()</script>',
  })
  assert.equal(r.functions.size, 3)
  assert.deepEqual(r.paths, [['顶层', 'ok']])
})
test('object writes suppress stale links and CommonJS property exports remain callable', () => {
  const r = graph({
    'main.js':
      "const lib=require('./lib');lib.go();const obj={read(){}};const alias=obj;alias.read=other;obj.read()",
    'lib.js': 'module.exports.go=function work(){}',
  })
  assert.deepEqual(r.paths, [['顶层', 'go']])
  assert.equal(r.unresolved.length, 1)
})
