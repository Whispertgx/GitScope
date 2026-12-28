import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { hostedShell } from '../src/pages.js'
import { readHistory } from '../src/history.js'
import { offlineReport, ui } from '../src/report.js'
import { readSnapshot, entryFor } from '../ui/site.js'
import { searchLines, sourceWindow, centralFile } from '../ui/source.js'

test('source search treats punctuation literally and returns one UTF-16 position per line', () => {
  const files = [
    { name: 'a', source: '// 中🌱.[a] .[a]\n\n.[A]\n  .[a]' },
    { name: 'b', source: '.[a]\n' },
  ]
  const page = searchLines(files, '.[a]', 0, 2)
  assert.equal(page.more, true)
  assert.deepEqual(
    page.hits.map((h) => [h.name, h.line, h.column]),
    [
      ['a', 1, 7],
      ['a', 4, 3],
    ],
  )
  assert.deepEqual(searchLines(files, '.[a]', 2, 2), {
    hits: [{ name: 'b', line: 1, column: 1, snippet: '.[a]' }],
    more: false,
  })
  assert.equal(searchLines(files, '').hits.length, 0)
  assert.equal(searchLines(files, '\n').hits.length, 0)
})
test('code windows cover every line exactly once and keep small reference excerpts', () => {
  assert.deepEqual(sourceWindow(0, 0), [0, 0])
  assert.deepEqual(sourceWindow(482, 240), [0, 240])
  assert.deepEqual(sourceWindow(482, 241), [240, 480])
  assert.deepEqual(sourceWindow(482, 482), [480, 482])
  assert.deepEqual(sourceWindow(482, 481, true), [477, 482])
})
test('graph starting point counts neighbours, not repeated imports', () => {
  const files = ['a', 'b', 'c'].map((name) => ({ name }))
  assert.equal(centralFile(files, []), 'a')
  assert.equal(
    centralFile(files, [...Array(20).fill({ from: 'a', to: 'b' }), { from: 'b', to: 'c' }]),
    'b',
  )
})
test('line URLs reject stale, fractional and out of range locations', () => {
  const r = { files: [{ name: 'p', lines: 300, routines: [] }] }
  const lookup = (n) => entryFor(r, new URLSearchParams('file=p&line=' + n))
  assert.equal(lookup(245).line, 245)
  for (const n of [0, -1, 301, 2.1, 'text', '']) {
    assert.equal(lookup(n).missing, true)
    assert.equal(lookup(n).line, 0)
  }
})
test('gzip, transparent HTTP decompression and plain JSON preserve snapshot content', async () => {
  const json = JSON.stringify({ name: '中文', source: '</script>' })
  for (const [body, file] of [
    [gzipSync(json), 'a.json.gz'],
    [json, 'b.json.gz'],
    [json, 'c.json'],
  ])
    assert.deepEqual(await readSnapshot(new Response(body), file), JSON.parse(json))
  await assert.rejects(readSnapshot(new Response(gzipSync(json).subarray(0, 11)), 'a.json.gz'))
})
test('offline and hosted reports share source navigation and keep untrusted source inert', () => {
  const report = offlineReport([{ source: '</script><img src=x>' }])
  assert.ok(!report.includes('<img src=x>'))
  assert.ok(!report.includes('<script src='))
  assert.match(report, /function searchLines/)
  assert.match(report, /id="text-mode"/)
  assert.match(ui('home.html'), /href="GitScope-offline.html" download/)
})
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'gs-release-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (args, input) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Demo',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd, input },
    )
  git(['init', '-q'])
  writeFileSync(join(cwd, 'a.js'), '// input')
  git(['add', 'a.js'])
  git(['commit', '-qm', 'start'])
  return { cwd, git }
}
test('32-commit batches preserve empty commits across the boundary and retry overflowing buffers', (t) => {
  const { git } = fixture(t)
  for (let j = 1; j <= 33; j++) git(['commit', '--allow-empty', '-qm', String(j)])
  let count = 0
  const normal = readHistory(
    (args, input) => {
      if (args[0] === 'diff-tree') count++
      return git(args, input)
    },
    'HEAD',
    50,
  )
  assert.equal(count, 2)
  assert.equal(normal.commits.length, 34)
  assert.equal(normal.commits[0].changes[0].status, 'A')
  assert.equal(normal.commits.at(-1).title, '33')
  const split = readHistory(
    (args, input) => {
      if (args[0] === 'diff-tree' && input.trim().split('\n').length > 16)
        throw Object.assign(Error(), { code: 'ENOBUFS' })
      return git(args, input)
    },
    'HEAD',
    50,
  )
  assert.deepEqual(split, normal)
})
test('custom outputs create parent directories, refuse to overwrite and require an HTML extension', (t) => {
  const { cwd } = fixture(t)
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args, '.'], { cwd, stdio: 'pipe' })
  run('--history=0', '--output', 'notes/review.html')
  const path = join(cwd, 'notes/review.html')
  const html = readFileSync(path, 'utf8')
  assert.match(html, /"history":null/)
  assert.throws(() => run('--output=notes/review.html'), /EEXIST/)
  assert.equal(readFileSync(path, 'utf8'), html)
  assert.throws(() => run('--output=other.txt'), /html/)
})

test('hosted style and script links agree with CSP while offline data stays local', () => {
  const hosted = hostedShell([], 'abc')
  assert.match(hosted, /style-src 'self' 'unsafe-inline'/)
  assert.match(hosted, /script-src 'self'; connect-src 'self'/)
  assert.ok(hosted.includes('href="style.css?v=abc"'))
  assert.ok(hosted.includes('src="viewer.js?v=abc"'))
  assert.ok(!offlineReport([]).includes("connect-src 'self'"))
})
