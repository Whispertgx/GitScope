import { supported } from './analyze.js'

const snapshotBudget = 6 * 1024 * 1024
const fileLimit = 512 * 1024
const changeLimit = 20000
export const defaultDepth = 100

export function depthOf(value) {
  if (!/^\d+$/.test(String(value)) || Number(value) > 500)
    throw Error('--history 需要 0 到 500 之间的整数')
  return Number(value)
}

// Git emits the raw records first, then numstat. Read NUL-delimited names
// separately so that tabs, line breaks and rename pairs stay unambiguous.
function loadBatch(git, batch) {
  const live = batch.filter((c) => !c.boundary)
  for (const commit of batch) commit.changes = []
  if (!live.length) return
  // Explicit parents keep merge diffs first-parent only. --always also
  // writes a header for commits whose trees are identical.
  let raw
  try {
    raw = git(
      [
        'diff-tree',
        '--stdin',
        '--always',
        '--root',
        '-r',
        '-z',
        '--raw',
        '--numstat',
        '--no-abbrev',
        '--no-relative',
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames=50%',
      ],
      live.map((c) => [c.sha, c.parent].filter(Boolean).join(' ') + '\n').join(''),
    )
  } catch (error) {
    if (error.code !== 'ENOBUFS' || live.length < 2) throw error
    const mid = Math.floor(live.length / 2)
    loadBatch(git, live.slice(0, mid))
    loadBatch(git, live.slice(mid))
    return
  }
  const fields = raw.toString().split('\0')
  let i = 0
  for (const commit of live) {
    if (fields[i++] !== commit.sha) throw Error('Git 提交顺序与历史记录不匹配')
    const changes = []
    while (fields[i]?.startsWith(':')) {
      const [beforeMode, afterMode, before, after, status] = fields[i++].slice(1).split(' ')
      const old = fields[i++]
      const path = status[0] === 'R' ? fields[i++] : old
      changes.push({
        path,
        ...(old === path ? {} : { old }),
        status: status[0],
        before: beforeMode === '000000' ? null : before,
        after: afterMode === '000000' ? null : after,
        beforeMode,
        afterMode,
      })
    }
    for (const change of changes) {
      const match = fields[i++]?.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/)
      if (!match) throw Error('无法读取 Git 行数统计')
      const old = match[3] || fields[i++]
      const path = match[3] || fields[i++]
      if (path !== change.path || old !== (change.old ?? change.path))
        throw Error('Git 统计与文件路径不匹配')
      change.binary = match[1] === '-'
      change.add = change.binary ? 0 : Number(match[1])
      change.del = change.binary ? 0 : Number(match[2])
    }
    commit.changes = changes
  }
  if (i !== fields.length - 1 || fields[i] !== '') throw Error('Git 变更记录未完整解析')
}

// Apply renames as a batch. An unrelated file reusing a deleted path must
// not inherit its history. An unseen file may predate the selected window.
function assignTracks(commits) {
  const paths = new Map()
  let next = 1
  for (const c of commits) {
    for (const f of c.changes) {
      const old = f.old ?? f.path
      f.track = (f.before && paths.get(old)) || next++
    }
    for (const f of c.changes) if (f.before) paths.delete(f.old ?? f.path)
    for (const f of c.changes) if (f.after) paths.set(f.path, f.track)
  }
}

export function eligible(path, mode) {
  return (
    mode.startsWith('100') &&
    (supported(path) || /\.md$/i.test(path)) &&
    !/(^|\/)(node_modules|vendor|\.venv|venv|__pycache__|site-packages|dist|build|coverage|\.next)\/|\.min\.js$/.test(
      path,
    )
  )
}

function readVersions(git, commits) {
  const ids = new Set()
  for (const commit of [...commits].reverse()) {
    for (const f of commit.changes) {
      if (f.binary) continue
      if (f.after && eligible(f.path, f.afterMode)) ids.add(f.after)
      if (f.before && eligible(f.old ?? f.path, f.beforeMode)) ids.add(f.before)
    }
  }
  const versions = {}
  if (!ids.size) return { versions, omitted: 0 }
  const sizes = git(['cat-file', '--batch-check'], [...ids].join('\n') + '\n')
    .toString()
    .trim()
    .split('\n')
  const selected = []
  let remaining = snapshotBudget
  for (const line of sizes) {
    const [id, type, size] = line.split(' ')
    if (type !== 'blob' || !ids.has(id) || Number(size) > Math.min(fileLimit, remaining)) continue
    selected.push(id)
    remaining -= Number(size)
  }
  if (selected.length) {
    const raw = git(['cat-file', '--batch'], selected.join('\n') + '\n')
    let start = 0
    for (const id of selected) {
      const end = raw.indexOf(10, start)
      const [oid, type, size] = raw.toString('ascii', start, end).split(' ')
      if (oid !== id || type !== 'blob' || !/^\d+$/.test(size)) throw Error('历史对象读取失败')
      const bytes = raw.subarray(end + 1, end + 1 + Number(size))
      start = end + 2 + Number(size)
      if (!bytes.includes(0)) versions[id] = bytes.toString('utf8')
    }
  }
  return { versions, omitted: ids.size - Object.keys(versions).length }
}

export function readHistory(git, rev, depth = defaultDepth) {
  depth = depthOf(depth)
  if (!depth) return null
  const shallow = git(['rev-parse', '--is-shallow-repository']).toString().trim() === 'true'
  const rows = git([
    'log',
    '--first-parent',
    '--no-color',
    '--no-show-signature',
    '--no-notes',
    '--no-decorate',
    '-z',
    '--format=%H%x00%P%x00%cs%x00%an%x00%s',
    '-n',
    String(depth + 1),
    rev,
    '--',
  ])
    .toString()
    .split('\0')
  rows.pop()
  const commits = []
  const pending = []
  for (let i = 0; i < rows.length && pending.length < depth; i += 5) {
    const [sha, parents, date, author, title] = rows.slice(i, i + 5)
    const parent = parents.split(' ')[0] || null
    const boundary = shallow && !parent
    const commit = { sha, parent, date, author, title, merge: parents.includes(' '), boundary }
    pending.push(commit)
  }
  let count = 0
  batches: for (let i = 0; i < pending.length; i += 32) {
    const batch = pending.slice(i, i + 32)
    loadBatch(git, batch)
    for (const commit of batch) {
      if (count + commit.changes.length > changeLimit) break batches
      count += commit.changes.length
      commits.push(commit)
    }
  }
  commits.reverse()
  assignTracks(commits)
  return {
    commits,
    shallow,
    truncated: rows.length / 5 > commits.length,
    depth,
    ...readVersions(git, commits),
  }
}
