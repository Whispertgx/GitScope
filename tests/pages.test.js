import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publicSnapshot, projects, buildSite } from '../src/pages.js'
import { scriptData, reportShell, viewerCode } from '../src/report.js'
import { findEntries, entryFor, createSite } from '../ui/site.js'
import { parse } from '@babel/parser'

const catalog = projects.map(({ name, rev }, i) => ({
  name,
  rev: rev ?? 'a'.repeat(40),
  filename: i + '.json',
}))
function sample(i = 0) {
  const { name, rev } = catalog[i]
  const { github, file, fn } = projects[i]
  return {
    name,
    github,
    rev,
    files: [{ name: file, routines: [{ name: fn, line: 5 }] }],
    edges: [],
    history: { frames: [{}, {}], commits: [{ author: 'A' }, { author: 'B' }, { author: 'A' }] },
  }
}

test('published history keeps distinct identities without changing local authors', () => {
  const r = sample()
  const output = publicSnapshot(r, projects[0], r.rev)
  assert.deepEqual(
    output.history.commits.map((c) => c.author),
    ['贡献者 1', '贡献者 2', '贡献者 1'],
  )
  assert.equal(r.history.commits[0].author, 'A')
})
test('a wrong remote, SHA, shallow clone or missing entry stops the build', () => {
  const r = sample(1)
  for (const overrides of [
    { github: null },
    { rev: 'different' },
    { files: [] },
    { history: { frames: [{}], shallow: true } },
    { history: { frames: [{ gap: 'missing' }] } },
  ])
    assert.throws(() => publicSnapshot({ ...r, ...overrides }, projects[1], projects[1].rev))
})
test('unrelated files cannot leak from an existing output directory', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gs-pages-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'scratch.txt'), 'local')
  assert.throws(() => buildSite(['.', '.', '.'], dir), /为空/)
  assert.deepEqual(readdirSync(dir), ['scratch.txt'])
})
test('home search matches multiple keywords and ranks exact functions above paths', () => {
  const rows = [
    ['A', 'test/parse.js'],
    ['B', 'mod.js', 'parse', 18],
    ['C', 'parse.py', 'parseOutput', 4],
  ]
  assert.equal(findEntries(rows, 'parse')[0][0], 'B')
  assert.deepEqual(findEntries(rows, '  MoD.Js  PARSE '), [rows[1]])
  assert.deepEqual(findEntries(rows, ' '), [])
  assert.equal(findEntries(Array(80).fill(rows[0]), 'parse').length, 30)
})
test('deep links select the right same-name function and tolerate stale paths', () => {
  const r = sample(1)
  r.files[0].routines.push({ name: 'decode', line: 31 })
  const target = entryFor(r, new URLSearchParams('file=project.js&fn=decode&line=31'))
  assert.equal(target.fn.line, 31)
  assert.equal(entryFor(r, new URLSearchParams('file=unknown')).missing, true)
  assert.equal(entryFor(r, new URLSearchParams('file=project.js&fn=missing')).missing, true)
})
test('a single snapshot loads once and comparison requests only the remaining files', async () => {
  const seen = []
  const site = createSite(catalog, async (url) => {
    seen.push(url)
    return { ok: true, json: async () => sample(Number(url[0])) }
  })
  await Promise.all([site.ensure(2), site.ensure(2)])
  assert.deepEqual(seen, ['2.json'])
  await site.all()
  assert.deepEqual(seen, ['2.json', '0.json', '1.json'])
  assert.equal(site.repos[0].name, 'GitScope')
  assert.equal(catalog[0].files, undefined)
})
test('failed requests and wrong revisions do not poison a retry', async () => {
  let n = 0
  const site = createSite(catalog, async () => {
    n++
    return { ok: n !== 1, status: 404, json: async () => sample(n === 2 ? 1 : 0) }
  })
  await assert.rejects(site.ensure(0), /404/)
  await assert.rejects(site.ensure(0), /不匹配/)
  assert.equal((await site.ensure(0)).name, 'GitScope')
})
test('the combined viewer parses as a module and embedded labels stay JSON', () => {
  parse(viewerCode(), { sourceType: 'module' })
  const value = ['</script><h1>unsafe</h1>', '$&', '文件']
  const data = scriptData(value)
  assert.deepEqual(JSON.parse(data), value)
  assert.ok(!data.includes('<'))
  assert.ok(reportShell('', data).includes(data))
})
