import { indexEvolution } from './evolution.js'
import { readHistory } from './history.js'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { analyze, supported } from './analyze.js'

const fileLimit = 512 * 1024,
  totalLimit = 8 * 1024 * 1024
export function scan(dir, { history } = {}) {
  const git = (args, input) =>
    execFileSync('git', args, {
      cwd: dir,
      input,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  const rev = git(['rev-parse', '--verify', 'HEAD^{commit}']).toString().trim()
  const list = git(['ls-tree', '--full-tree', '-r', '-l', '-z', rev]).toString().split('\0')
  let bytes = 0
  const items = [],
    skipped = []
  for (const row of list) {
    const match = row.match(/^100(?:644|755) blob ([0-9a-f]+) +([0-9]+)\t([\s\S]+)$/)
    if (!match) continue
    const [, id, size, name] = match
    if (
      !supported(name) ||
      /(^|\/)(node_modules|vendor|\.venv|venv|__pycache__|site-packages|dist|build|coverage|\.next)\/|\.min\.js$/.test(
        name,
      )
    )
      continue
    if (+size > fileLimit) {
      skipped.push(name)
      continue
    }
    bytes += +size
    if (bytes > totalLimit || items.length >= 1500)
      throw Error('仓库超过当前上限（8 MiB 或 1500 个源文件）')
    items.push({ name, id })
  }
  if (!items.length) throw Error('当前提交没有可索引的 Python、JS、TS、HTML 或 CSS 文件')
  const blobs = git(['cat-file', '--batch'], items.map((i) => i.id + '\n').join(''))
  let pos = 0
  const sources = new Map()
  for (const { name, id } of items) {
    const end = blobs.indexOf(10, pos)
    const [oid, type, size] = blobs.toString('ascii', pos, end).split(' ')
    if (id !== oid || type !== 'blob' || !/^\d+$/.test(size)) throw Error('Git 对象读取失败')
    const body = blobs.subarray(end + 1, end + 1 + Number(size))
    pos = end + 2 + Number(size)
    if (body.includes(0)) {
      skipped.push(name)
      continue
    }
    sources.set(
      name,
      body
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n'),
    )
  }
  if (!sources.size) throw Error('未找到可读的文本源码')
  let github = null
  try {
    const remote = git(['remote', 'get-url', 'origin'])
      .toString()
      .trim()
      .replace(/\.git$/, '')
    const m = remote.match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/i)
    if (m) github = m[1]
  } catch {
    /* local-only repo */
  }
  const repo = {
    name: path.basename(path.resolve(dir)),
    rev,
    github,
    skipped,
    ...analyze(sources),
    history: readHistory(git, rev, history),
  }
  indexEvolution(repo.history, repo, items)
  return repo
}
