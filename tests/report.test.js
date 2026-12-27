import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parse } from 'parse5'
import { scan } from '../src/repository.js'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
function fixture(t, files) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'gitscope-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd })
  git('init', '-q')
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    writeFileSync(path.join(cwd, name), content)
  }
  symlinkSync(Object.keys(files)[0], path.join(cwd, 'link.js'))
  git('add', '.')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '--no-gpg-sign',
    '-qm',
    'snapshot',
  )
  return cwd
}

test('indexes committed UTF-8 blobs only, excludes links, binary and oversized files', (t) => {
  const dir = fixture(t, {
    '中文 文件.js': '// 已提交\r\n',
    'binary.js': 'a\0b',
    'large.js': 'a'.repeat(524289),
  })
  writeFileSync(path.join(dir, '中文 文件.js'), 'edited')
  writeFileSync(path.join(dir, 'private.js'), 'untracked')
  const report = scan(dir)
  assert.deepEqual(
    report.files.map((f) => [f.name, f.source]),
    [['中文 文件.js', '// 已提交\n']],
  )
  assert.deepEqual(report.skipped.sort(), ['binary.js', 'large.js'])
  assert.equal(report.github, null)
})

test('embeds multiple snapshots as JSON without turning source text into scripts', (t) => {
  const source = "throw Error('</script><script>window.injected=true</script>')"
  const cwd = fixture(t, { 'sample.js': source })
  const other = fixture(t, { 'other.ts': 'export type User = string' })
  execFileSync(process.execPath, [cli, cwd, other], { cwd })
  const html = readFileSync(path.join(cwd, 'dist/index.html'), 'utf8')
  assert.match(html, /<style>[^<]*:root/)
  assert.doesNotMatch(html, /<link[^>]*href="style\.css"/)
  const stack = [parse(html)],
    scripts = []
  while (stack.length) {
    const node = stack.pop()
    if (node.tagName === 'script') scripts.push(node)
    stack.push(...(node.childNodes || []))
  }
  assert.equal(scripts.length, 2)
  const data = scripts.find((s) => s.attrs.some((a) => a.value === 'application/json'))
  const repos = JSON.parse(data.childNodes[0].value)
  assert.equal(repos[0].files[0].source, source)
  assert.equal(repos[1].files[0].symbols[0].name, 'User')
})

test('Python snapshot skips virtual environments and does not import a project module', (t) => {
  const cwd = fixture(t, {
    'main.py': '\ufefffrom pkg import f\r\nf()',
    'pkg.py': 'raise RuntimeError("not imported")\ndef f(): pass',
    '.venv/lib/fake.py': 'def fake(): pass',
  })
  const r = scan(cwd)
  assert.deepEqual(
    r.files.map((f) => f.name),
    ['main.py', 'pkg.py'],
  )
  assert.deepEqual(r.issues, [])
  assert.equal(r.calls.length, 1)
  assert.equal(r.calls[0].line, 2)
  assert.equal(r.edges[0].to, 'pkg.py')
})

test('only Python snapshots require an interpreter and failures explain the override', (t) => {
  const js = fixture(t, { 'main.js': 'function run(){} run()' })
  const py = fixture(t, { 'main.py': 'print("demo")' })
  const options = {
    cwd: js,
    env: { ...process.env, GITSCOPE_PYTHON: path.join(js, 'absent') },
    stdio: 'pipe',
  }
  execFileSync(process.execPath, [cli, js], options)
  const before = readFileSync(path.join(js, 'dist/index.html'), 'utf8')
  assert.throws(() => execFileSync(process.execPath, [cli, py], options), /GITSCOPE_PYTHON/)
  assert.equal(readFileSync(path.join(js, 'dist/index.html'), 'utf8'), before)
})
