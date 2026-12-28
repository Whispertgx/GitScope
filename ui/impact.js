// The original edge points from a consumer to its dependency. Reverse it
// for traversal, keeping every site on the original consumer.
export function impactGraph(repo, kind) {
  const nodes = new Map()
  const reverse = new Map()
  const functions = kind === 'function'
  for (const file of repo.files) {
    const entry = { file: file.name, test: file.test }
    if (functions) {
      for (const fn of file.routines) {
        const { id, name, line, column, complexity } = fn
        nodes.set(id, { ...entry, id, name, line, column, complexity })
      }
    } else nodes.set(file.name, { ...entry, id: file.name, name: file.name })
  }
  for (const edge of functions ? repo.calls : repo.edges) {
    const { from, to } = edge
    if (!nodes.has(from) || !nodes.has(to)) continue
    if (!reverse.has(to)) reverse.set(to, new Map())
    const users = reverse.get(to)
    if (!users.has(from)) users.set(from, [])
    users.get(from).push(edge)
  }
  return { nodes, reverse, kind }
}

// One multi-source BFS. Store the shortest-path DAG, not the (potentially
// exponential) set of paths. Roots and cycles never contribute to totals.
export function traceImpact(graph, roots) {
  const reached = new Map()
  const queue = []
  function enqueue(id, depth) {
    const row = { ...graph.nodes.get(id), depth, parents: [] }
    reached.set(id, row)
    queue.push(row)
    return row
  }
  for (const id of roots) if (graph.nodes.has(id) && !reached.has(id)) enqueue(id, 0)
  const count = queue.length
  for (let i = 0; i < queue.length; i++) {
    const row = queue[i]
    for (const [user, sites] of graph.reverse.get(row.id) ?? []) {
      const next = reached.get(user) ?? enqueue(user, row.depth + 1)
      if (next.depth === row.depth + 1) next.parents.push({ id: row.id, sites })
    }
  }
  const results = queue.slice(count)
  return { reached, roots: queue.slice(0, count), results }
}

export function impactPath(reached, target, choices = new Map()) {
  let node = reached.get(target)
  const path = []
  while (node) {
    const via = node.parents[choices.get(node.id)] ?? node.parents[0]
    path.push({ node, via })
    node = via && reached.get(via.id)
  }
  return path.reverse()
}

// Path strings alone are insufficient when a file was removed and recreated.
export function projectChanges(changes, tracks, files) {
  const byTrack = new Map(tracks.map((t) => [t.id, t]))
  const mapped = [],
    skipped = []
  for (const change of changes) {
    const track = byTrack.get(change.track)
    if (!track || track.deleted || !files.has(track.path)) {
      skipped.push({ path: change.path, reason: track?.deleted ? '已删除' : '当前未索引' })
    } else mapped.push({ path: change.path, current: track.path })
  }
  return { mapped, skipped }
}

export function filterImpact(rows, scope, depth, query) {
  const term = query.trim().toLowerCase()
  return rows.filter(
    (r) =>
      (!depth || r.depth <= depth) &&
      (scope !== 'direct' || r.depth === 1) &&
      (scope !== 'indirect' || r.depth > 1) &&
      (scope !== 'tests' || r.test) &&
      (!term || (r.name + ' ' + r.file).toLowerCase().includes(term)),
  )
}

export function impactReport(repo, graph, trace, range) {
  return {
    repository: repo.name,
    revision: repo.rev,
    kind: graph.kind,
    range,
    roots: trace.roots,
    results: trace.results,
    testFiles: [...new Set(trace.results.filter((r) => r.test).map((r) => r.file))],
  }
}

export function mountImpact({
  showPath,
  $,
  el,
  button,
  repo,
  files,
  routines,
  tracks,
  open,
  source,
  active,
}) {
  const kind = $('impact-kind'),
    file = $('impact-file'),
    fn = $('impact-fn')
  const query = $('impact-search'),
    depth = $('impact-depth'),
    list = $('impact-list'),
    panel = $('impact-path')
  const graphs = new Map(),
    choices = new Map()
  let range,
    graph,
    trace,
    selected,
    scope = 'all',
    page = 0
  const pageSize = 50
  const lineCache = new Map()
  const short = (sha) => sha.slice(0, 7)
  const caption = (n) => (graph.kind === 'file' ? n.file : n.name + ' · ' + n.file + ' L' + n.line)
  const siteLabel = (s) => 'L' + s.line + (s.column ? ':' + s.column : '')
  const hasFunctions = routines.size > 0
  file.replaceChildren()
  fn.replaceChildren()
  kind.value = 'file'
  kind.options[1].disabled = !hasFunctions
  kind.options[2].disabled = true

  function fillFiles(preferred, id) {
    const available = repo.files.filter((f) => kind.value !== 'function' || f.routines.length)
    file.replaceChildren(...available.map((f) => new Option(f.name, f.name)))
    if (available.some((f) => f.name === preferred)) file.value = preferred
    fillFunctions(id)
  }
  function fillFunctions(id) {
    fn.replaceChildren()
    if (kind.value !== 'function') return
    for (const r of files.get(file.value).routines)
      fn.add(new Option(r.name + ' · L' + r.line + ':' + r.column, r.id))
    if (id && routines.get(id)?.file === file.value) fn.value = id
  }
  function start() {
    const { name, id } = active()
    kind.value = id ? 'function' : 'file'
    fillFiles(name, id)
    run()
  }
  function fromHistory({ changes, base, end, filtered }) {
    const projection = projectChanges(changes, tracks, files)
    range = { base, end, filtered, ...projection }
    kind.options[2].disabled = false
    kind.value = 'range'
    fillFiles(projection.mapped[0]?.current ?? active().name)
    run()
  }
  function showRange() {
    const box = $('impact-projection')
    box.hidden = kind.value !== 'range'
    box.replaceChildren()
    if (box.hidden) return
    box.open = !range.mapped.length
    const label = (range.base === null ? '空仓库' : short(range.base)) + ' → ' + short(range.end)
    box.append(
      el(
        'summary',
        '',
        label +
          (range.filtered ? ' · 已按文件筛选' : '') +
          ' · ' +
          range.mapped.length +
          ' 个起点，跳过 ' +
          range.skipped.length +
          ' 个文件',
      ),
    )
    const items = el('div', 'i-mapping')
    for (const { path, current } of range.mapped)
      items.append(
        button('', (path === current ? path : path + ' → ' + current) + ' ↗', () =>
          source(current),
        ),
      )
    for (const { path, reason } of range.skipped)
      items.append(el('span', '', path + ' · ' + reason))
    box.append(items)
  }
  function run() {
    open()
    const multi = kind.value === 'range',
      mode = multi ? 'file' : kind.value
    file.hidden = multi
    fn.hidden = mode !== 'function'
    showRange()
    if (!graphs.has(mode)) graphs.set(mode, impactGraph(repo, mode))
    graph = graphs.get(mode)
    const roots = multi
      ? range.mapped.map((f) => f.current)
      : [mode === 'file' ? file.value : fn.value]
    trace = traceImpact(graph, roots)
    choices.clear()
    selected = null
    query.value = ''
    page = 0
    scope = 'all'
    const max = trace.results.at(-1)?.depth ?? 0
    depth.replaceChildren(new Option('全部层级', '0'))
    for (let i = 1; i < max; i++) depth.add(new Option('最多 ' + i + ' 层', String(i)))
    depth.disabled = max < 2
    const rows = trace.results
    const direct = rows.filter((r) => r.depth === 1).length
    const tests = rows.filter((r) => r.test)
    const stats = $('impact-stats')
    stats.replaceChildren()
    for (const [key, label, count] of [
      ['all', '全部', rows.length],
      ['direct', '直接', direct],
      ['indirect', '间接', rows.length - direct],
      ['tests', '测试', tests.length],
    ]) {
      const b = button('', '', () => {
        scope = key
        page = 0
        render()
      })
      b.dataset.scope = key
      b.append(el('span', '', label), el('strong', '', count))
      stats.append(b)
    }
    const testFiles = new Set(tests.map((n) => n.file))
    $('impact-note').textContent =
      (multi ? '变更映射到当前版本 ' + short(repo.rev) + '。' : '') +
      (mode === 'file' ? '按文件引用追踪。' : '按调用方追踪，包含顶层调用。') +
      '最远 ' +
      max +
      ' 层，涉及 ' +
      testFiles.size +
      ' 个测试文件。'
    render()
  }
  function render() {
    for (const b of $('impact-stats').children)
      b.setAttribute('aria-pressed', String(b.dataset.scope === scope))
    const rows = filterImpact(trace.results, scope, +depth.value, query.value)
    $('impact-count').textContent = rows.length + (graph.kind === 'file' ? ' 个文件' : ' 个调用方')
    $('impact-pages').hidden = rows.length <= pageSize
    $('impact-page').textContent = page + 1 + ' / ' + Math.ceil(rows.length / pageSize)
    $('impact-prev').disabled = page === 0
    $('impact-next').disabled = (page + 1) * pageSize >= rows.length
    const visible = rows.slice(page * pageSize, (page + 1) * pageSize)
    list.replaceChildren()
    list.scrollTop = 0
    panel.replaceChildren()
    if (!visible.length) {
      const reason = !trace.roots.length
        ? '没有可映射到当前源码的文件。'
        : !trace.results.length
          ? '在已解析的关系中，没有找到依赖这些起点的其他节点。'
          : '没有符合筛选条件的结果。'
      list.append(el('p', 'empty', reason))
      return
    }
    function select(n, b) {
      selected = n.id
      for (const item of list.children) item.setAttribute('aria-pressed', String(item === b))
      panel.scrollTop = 0
      pathView()
    }
    for (const n of visible) {
      const b = button('i-row', '', () => select(n, b))
      const label = el('span', 'q-path')
      label.append(el('strong', '', n.name))
      if (graph.kind === 'function') label.append(el('small', '', n.file + ' · L' + n.line))
      b.title = caption(n)
      b.append(el('span', 'i-depth', n.depth + ' 层'), label)
      if (n.test) b.append(el('span', 'i-test', '测试'))
      list.append(b)
    }
    const i = Math.max(
      0,
      visible.findIndex((n) => n.id === selected),
    )
    const item = list.children[i]
    select(visible[i], item)
    if (item.offsetTop + item.offsetHeight > list.clientHeight) list.scrollTop = item.offsetTop
  }
  function pathView() {
    const path = impactPath(trace.reached, selected, choices)
    const title = el('div', 'row')
    title.append(
      el('h2', '', '最短影响路径 · ' + (path.length - 1) + ' 层'),
      button('q-link', '在架构图中查看 ↗', () => showPath(path, graph.kind)),
    )
    panel.replaceChildren(title)
    for (const { node, via } of path) {
      const step = el('div', 'i-step')
      const label = button('i-node', caption(node) + ' ↗', () =>
        source(node.file, node.line, graph.kind === 'function' ? node.id : null),
      )
      if (!via) {
        step.append(el('span', 'count', '起点'), label)
      } else {
        const info = el('div', 'row')
        info.append(
          el(
            'span',
            'count',
            node.depth + ' 层 · ' + (graph.kind === 'function' ? '调用上一步' : '引用上一步'),
          ),
        )
        if (node.complexity) info.append(el('span', 'count', '复杂度 ' + node.complexity))
        step.append(info, label)
        if (node.parents.length > 1) {
          const viaPicker = el('select', '')
          viaPicker.setAttribute('aria-label', '第 ' + node.depth + ' 层的上一步')
          node.parents.forEach((p, i) =>
            viaPicker.add(new Option('经 ' + caption(trace.reached.get(p.id)), i)),
          )
          viaPicker.value = String(node.parents.indexOf(via))
          viaPicker.onchange = () => {
            choices.set(node.id, +viaPicker.value)
            pathView()
          }
          step.append(viaPicker)
        }
        if (!lineCache.has(node.file))
          lineCache.set(node.file, files.get(node.file).source.split('\n'))
        const lines = lineCache.get(node.file)
        const sites = el('div', 'i-sites')
        for (const s of via.sites) {
          const b = button('', '', () => source(node.file, s.line, null, s.column ?? 0))
          const snippet = lines[s.line - 1]?.trim() || s.kind
          b.title = snippet
          b.append(el('span', '', siteLabel(s)), el('code', '', snippet))
          sites.append(b)
        }
        step.append(sites)
      }
      panel.append(step)
    }
  }
  $('impact-export').onclick = () => {
    const data = impactReport(repo, graph, trace, kind.value === 'range' ? range : null)
    const link = el('a', '')
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    )
    link.download = repo.name + '-' + short(repo.rev) + '-impact.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  $('impact-tab').onclick = () => (trace ? open() : start())
  $('impact-current').onclick = start
  kind.onchange = () => {
    if (kind.value !== 'range') fillFiles(file.value)
    run()
  }
  file.onchange = () => {
    fillFunctions()
    run()
  }
  fn.onchange = run
  query.oninput = depth.onchange = () => {
    page = 0
    render()
  }
  $('impact-prev').onclick = () => {
    page--
    render()
  }
  $('impact-next').onclick = () => {
    page++
    render()
  }
  return fromHistory
}
