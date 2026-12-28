// Walk backwards from HEAD. The history window need not start at the root.
// Never infer a missing version from a nearby commit or a current file path.
import { supported, referenceIndex, testPath } from './analyze.js'
import { eligible } from './history.js'

const budget = 6 * 1024 * 1024
const normalize = (text) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
const included = (path, mode) => supported(path) && eligible(path, mode)

export function indexEvolution(history, head, items, limit = budget) {
  if (!history?.commits.length) return
  const { commits, versions } = history
  const ids = new Map(items.map((i) => [i.name, i.id]))
  const tree = new Map(head.files.map((f) => [f.name, ids.get(f.name)]))
  const current = new Map(head.files.map((f) => [ids.get(f.name), f]))
  const pool = new Map()
  const graphs = []
  const frames = []
  const references = referenceIndex()
  let remaining = limit
  function snapshot() {
    if (tree.size > 1500) return { gap: '超过文件数量上限' }
    const sources = new Map()
    const files = []
    let bytes = 0
    for (const [name, id] of tree) {
      const live = current.get(id)
      if (!live && !Object.hasOwn(versions, id)) return { gap: '历史源码未完整收录' }
      const source = live?.source ?? normalize(versions[id])
      bytes += Buffer.byteLength(source)
      if (bytes > 8 * 1024 * 1024) return { gap: '超过源码大小上限' }
      sources.set(name, source)
      const lines = live?.lines ?? source.split('\n').length - Number(source.endsWith('\n'))
      // HEAD content can also supply an older version with a different path.
      files.push([name, lines, +testPath(name), live?.name ?? null, live ? null : id])
    }
    const names = new Map(files.map(([name], i) => [name, i]))
    const index = references(sources, tree)
    if (index.gap) return index
    const edges = index.edges.map((e) => [
      names.get(e.from),
      names.get(e.to),
      e.line,
      e.column ?? null,
      e.kind,
    ])
    const graph = { files, edges, issues: index.issues }
    const size = Buffer.byteLength(JSON.stringify(graph))
    if (size > remaining) return { gap: '历史架构索引达到上限' }
    remaining -= size
    return { graph: graphs.push(graph) - 1 }
  }
  // -1 refers to the full current index, including its original source locations.
  let frame = { graph: -1 }
  for (let i = commits.length - 1; i >= 0; i--) {
    frames[i] = frame
    if (!i) break
    const changes = commits[i].changes
    if (
      !changes.some((f) => included(f.path, f.afterMode) || included(f.old ?? f.path, f.beforeMode))
    )
      continue
    // Remove the entire after-state before restoring names (renames can overlap).
    for (const f of changes) if (f.after) tree.delete(f.path)
    for (const f of changes) {
      const name = f.old ?? f.path
      if (f.before && included(name, f.beforeMode)) tree.set(name, f.before)
    }
    const key = JSON.stringify([...tree].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    if (!pool.has(key)) pool.set(key, snapshot())
    frame = pool.get(key)
  }
  history.graphs = graphs
  history.frames = frames
}
