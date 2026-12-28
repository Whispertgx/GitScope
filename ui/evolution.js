// History stores compact file and edge tuples. Expand only the selected graph,
// and recover text lazily from an existing blob or its identical HEAD copy.
export function graphAt(repo, index) {
  const { frames, graphs, commits } = repo.history
  const frame = frames[index]
  if (!frame || frame.gap) return null
  const rev = commits[index].sha
  if (frame.graph === -1)
    return {
      name: repo.name,
      rev,
      files: repo.files,
      edges: repo.edges,
      issues: repo.issues.length,
    }
  const graph = graphs[frame.graph]
  const files = graph.files.map(([name, lines, test, live, blob]) => ({
    name,
    lines,
    test: !!test,
    live,
    blob,
  }))
  const edges = graph.edges.map(([a, b, line, column, kind]) => ({
    from: files[a].name,
    to: files[b].name,
    line,
    column,
    kind,
  }))
  return { name: repo.name, rev, files, edges, issues: graph.issues }
}

export function versionText(repo, file) {
  if (file.source !== undefined) return file.source
  if (file.live !== null) return repo.files.find((f) => f.name === file.live).source
  return repo.history.versions[file.blob].replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

const topFolder = (name) => (name.includes('/') ? name.slice(0, name.indexOf('/') + 1) : '')
const pairKey = (from, to) => JSON.stringify([from, to])
export function graphStats(graph, tests, groups) {
  const files = graph.files.filter((f) => tests || !f.test)
  const incoming = new Map(files.map((f) => [f.name, new Set()]))
  const connected = new Set(),
    pairs = new Set()
  const edges = graph.edges.filter((e) => incoming.has(e.from) && incoming.has(e.to))
  let cross = 0
  for (const { from, to } of edges) {
    pairs.add(pairKey(from, to))
    incoming.get(to).add(from)
    connected.add(from)
    connected.add(to)
    if (topFolder(from) !== topFolder(to)) cross++
  }
  const central = [...incoming]
    .map(([name, set]) => ({ name, count: set.size }))
    .filter((f) => f.count)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 3)
  return {
    files: files.length,
    lines: files.reduce((sum, f) => sum + f.lines, 0),
    pairs: pairs.size,
    sites: edges.length,
    cross,
    isolated: files.length - connected.size,
    cycles: groups(files, edges).length,
    central,
  }
}

export function repositoryStats(repo, tests, groups) {
  const stats = graphStats(repo, tests, groups)
  const files = repo.files.filter((f) => tests || !f.test)
  const routines = files
    .flatMap((f) => f.routines)
    .filter((fn) => fn.kind !== 'module' && fn.complexity)
  return {
    ...stats,
    name: repo.name,
    rev: repo.rev,
    issues: repo.issues.length,
    skipped: repo.skipped.length,
    functions: routines.length,
    complex: routines.filter((fn) => fn.complexity > 10).length,
    perFile: stats.files ? Number((stats.pairs / stats.files).toFixed(2)) : null,
  }
}

// Match by Git file lineage, not just by name. A delete followed by an
// unrelated addition must not silently inherit the old module's dependencies.
export function graphChanges(left, right, range, tests) {
  const before = new Map(),
    after = new Map()
  range.forEach((f, i) => {
    if (f.before) before.set(f.old ?? f.path, i)
    if (f.after) after.set(f.path, i)
  })
  function collect(graph, tracks) {
    const files = new Map(
      graph.files
        .filter((f) => tests || !f.test)
        .map((f) => [f.name, tracks.get(f.name) ?? f.name]),
    )
    const result = new Map()
    for (const edge of graph.edges) {
      if (!files.has(edge.from) || !files.has(edge.to)) continue
      const key = pairKey(files.get(edge.from), files.get(edge.to))
      if (!result.has(key)) result.set(key, { from: edge.from, to: edge.to, lines: [] })
      result.get(key).lines.push(edge.line)
    }
    return result
  }
  const a = collect(left, before),
    b = collect(right, after)
  const changes = []
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const old = a.get(k),
      now = b.get(k)
    const delta = (now?.lines.length ?? 0) - (old?.lines.length ?? 0)
    const moved = old && now && (old.from !== now.from || old.to !== now.to)
    if (!delta && !moved) continue
    const kind = !old ? 'added' : !now ? 'removed' : delta ? 'count' : 'renamed'
    changes.push({ kind, old, now, delta })
  }
  return changes.sort(
    (a, b) =>
      Math.abs(b.delta) - Math.abs(a.delta) ||
      (a.now ?? a.old).from.localeCompare((b.now ?? b.old).from),
  )
}

const graphLabels = {
  files: '源码文件',
  lines: '源码行数',
  pairs: '文件依赖',
  sites: '引用位置',
  cross: '跨目录引用',
  cycles: '循环依赖组',
  isolated: '无连线文件',
}
const compareLabels = {
  ...graphLabels,
  perFile: '平均出度',
  functions: '函数',
  complex: '复杂度 > 10',
}
const changeLabels = { added: '新增', removed: '移除', count: '次数变化', renamed: '仅改名' }
const shortId = (rev) => rev.slice(0, 7)
const fmtCount = (n) => (n == null ? '—' : n.toLocaleString('en-US'))

function saveComparison(name, content, type) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([content], { type }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// Commit spacing is ordinal. Each bar is a snapshot, never an interpolated value.
function trendChart(name, rows, key, start, end, choose, preview, tests, narrow = false) {
  const width = narrow ? 448 : 960,
    left = 68,
    right = width - 28,
    base = 188
  const step = (right - left) / rows.length
  const svg = svgTag('svg', {
    width,
    height: 232,
    viewBox: '0 0 ' + width + ' 232',
    role: 'img',
    'aria-label': name + ' · ' + graphLabels[key] + '随提交变化',
  })
  svg.append(svgTag('rect', { width, height: 232, fill: '#15262f', rx: 10 }))
  const label = (x, y, s, fill = '#a9c3ca', size = 13, anchor = 'start') => {
    const t = svgText(x, y, s, fill, size)
    t.setAttribute('text-anchor', anchor)
    svg.append(t)
  }
  if (!narrow)
    label(
      24,
      31,
      abbreviate(name, 22) + '  /  ' + graphLabels[key] + (tests ? ' · 含测试' : ' · 不含测试'),
      '#f0f8f9',
      16,
    )
  for (const [i, x, color] of [
    [start, right - 216, '#ffd5a0'],
    [end, right, '#a2f2c9'],
  ]) {
    const row = rows[i]
    label(
      x,
      31,
      (i === start ? '起点 ' : '终点 ') + shortId(row.sha) + ' · ' + fmtCount(row.stats[key]),
      color,
      14,
      'end',
    )
  }
  const high = Math.max(1, ...rows.map((r) => r.stats?.[key] ?? 0))
  for (const n of new Set([0, Math.round(high / 2), high])) {
    const y = base - (127 * n) / high
    svg.append(
      svgTag('line', {
        x1: left,
        x2: right,
        y1: y,
        y2: y,
        stroke: '#37505c',
        'stroke-dasharray': n ? '4 5' : 'none',
      }),
    )
    label(left - 10, y + 4, fmtCount(n), undefined, 12, 'end')
  }
  rows.forEach((row, i) => {
    const val = row.stats?.[key]
    const h = val == null ? 7 : Math.max(2, (127 * val) / high)
    const x = left + i * step
    const w = Math.min(38, Math.max(1, step * 0.78))
    const fill = !row.stats
      ? '#ef9393'
      : i === end
        ? '#a2f2c9'
        : i === start
          ? '#ffd5a0'
          : i > start && i < end
            ? '#6ab99f'
            : '#465f6c'
    svg.append(
      svgTag('rect', {
        x: x + (step - w) / 2,
        y: base - h,
        width: w,
        height: h,
        fill,
        rx: Math.min(w / 4, 2),
      }),
    )
    const hit = svgTag('rect', { x, y: 48, width: step, height: 147, fill: 'transparent' })
    hit.append(
      svgTag(
        'title',
        {},
        shortId(row.sha) + ' · ' + (row.gap ?? fmtCount(val)) + ' · ' + row.title,
      ),
    )
    hit.onmouseenter = () => preview(i)
    if (row.stats) hit.onclick = (e) => choose(i, e.shiftKey)
    svg.append(hit)
  })
  label(left, 215, rows[0].date)
  label((left + right) / 2, 215, rows.length + ' 次主线提交', undefined, 13, 'middle')
  label(right, 215, rows.at(-1).date, undefined, 13, 'end')
  svg.onmouseleave = () => preview(end)
  return svg
}

export function mountComparison({
  $,
  el,
  button,
  repos,
  groups,
  range,
  showView,
  switchRepo,
  openMap,
  openSource,
  historyRange,
}) {
  const tests = $('ev-tests'),
    chart = $('ev-chart'),
    start = $('ev-start'),
    end = $('ev-end'),
    metric = $('ev-metric')
  let mode = repos.length > 1 ? 'compare' : 'evolve',
    changes = [],
    left,
    right,
    payload
  const selected = new Map()
  const index = () => Number($('repo').value)
  const activeRepo = () => repos[index()]
  const option = (key, text) => new Option(text, key)
  for (const [key, title] of Object.entries(graphLabels)) metric.add(option(key, title))
  metric.value = 'pairs'
  for (const [key, title] of Object.entries(changeLabels)) $('ev-kind').add(option(key, title))
  function controls(name) {
    mode = name
    showView('evolution')
    for (const id of ['compare', 'evolve']) {
      $('ev-' + id).setAttribute('aria-pressed', String(id === name))
      $('ev-' + id + '-body').hidden = id !== name
    }
    $('ev-warning').textContent = ''
    $('ev-chart-save').hidden = true
    $('ev-json').disabled = false
    if (name === 'compare') renderTable()
    else renderHistory()
  }
  function renderTable() {
    const summaries = repos.map((r) => repositoryStats(r, tests.checked, groups))
    payload = { mode, includeTests: tests.checked, repositories: summaries }
    const table = $('ev-table')
    table.style.setProperty('--repos', repos.length)
    table.replaceChildren()
    function row(title, values) {
      const tr = el('tr'),
        head = el('th', '', title)
      head.scope = 'row'
      tr.append(head)
      values.forEach((v, i) => {
        const cell = el('td', i === index() ? 'ev-active' : '')
        cell.append(v)
        tr.append(cell)
      })
      table.append(tr)
    }
    row(
      '当前版本',
      summaries.map((r, i) => {
        const box = el('div')
        box.append(el('strong', '', r.name), el('small', '', shortId(r.rev)))
        const go = button('q-link', '看演化', () => {
          if (i !== index()) switchRepo(i)
          controls('evolve')
        })
        go.setAttribute('aria-label', '查看 ' + r.name + ' 的架构演化')
        box.append(go)
        return box
      }),
    )
    for (const [key, label] of Object.entries(compareLabels)) {
      const max = Math.max(1, ...summaries.map((r) => r[key] ?? 0))
      row(
        label,
        summaries.map((r) => {
          const item = el('div', 'ev-number', fmtCount(r[key]))
          const bar = el('span')
          bar.style.width = (100 * (r[key] ?? 0)) / max + '%'
          item.append(bar)
          return item
        }),
      )
    }
    row(
      '被引用最多',
      summaries.map((r, i) => {
        const box = el('div', 'ev-top')
        if (!r.central.length) box.textContent = '—'
        for (const f of r.central) {
          const b = button('', f.name, () => {
            if (i !== index()) switchRepo(i)
            openSource(f.name)
          })
          b.append(el('strong', '', f.count))
          box.append(b)
        }
        return box
      }),
    )
    const notices = summaries
      .filter((r) => r.issues || r.skipped)
      .map((r) => r.name + ' 有 ' + r.issues + ' 条解析或路径提示，跳过 ' + r.skipped + ' 个文件。')
    if (repos.length === 1)
      notices.unshift('本次只收录一个仓库。可用 node src/cli.js . ../other 同时分析多个仓库。')
    $('ev-warning').textContent = notices.join(' ')
  }

  function renderHistory() {
    const repo = activeRepo(),
      h = repo.history
    const frames = h?.frames ?? []
    const valid = frames.flatMap((f, i) => (f.gap ? [] : [i]))
    const ready = valid.length >= 2
    $('ev-content').hidden = !ready
    $('ev-json').disabled = !ready
    $('ev-chart-save').hidden = !ready
    const notices = []
    if (!h) notices.push('这份报告关闭了历史索引。重新生成时请去掉 --history 0。')
    else if (!ready)
      notices.push(
        '至少需要两次有架构快照的提交。可增加 --history 的范围，或检查历史源码是否完整。',
      )
    if (h?.shallow) notices.push('浅克隆，仅显示本地可见的提交。')
    if (h?.truncated) notices.push('仅显示本次收录的历史区间。')
    if (valid.length < frames.length)
      notices.push(frames.length - valid.length + ' 个版本无法重建，图中用红色短线标出。')
    $('ev-warning').textContent = notices.join(' ')
    if (!ready) return
    const cached = new Map()
    const rows = h.commits.map(({ sha, date, title }, i) => {
      const { graph, gap } = frames[i]
      if (gap) return { sha, date, title, gap }
      if (!cached.has(graph)) {
        const data = graphAt(repo, i)
        cached.set(graph, { stats: graphStats(data, tests.checked, groups), issues: data.issues })
      }
      return { sha, date, title, ...cached.get(graph) }
    })
    let [a, b] = selected.get(repo) ?? [
      valid.find((i) => rows[i].stats.files > 0 && i < valid.at(-1)) ?? valid[0],
      valid.at(-1),
    ]
    function choose(i, first) {
      if (first) {
        if (i >= b) b = valid.at(-1)
        if (i < b) a = i
      } else {
        if (i <= a) a = valid[0]
        if (i > a) b = i
      }
      renderRange()
    }
    function preview(i) {
      const r = rows[i]
      $('ev-hover').textContent = [
        shortId(r.sha),
        r.date,
        r.gap ?? graphLabels[metric.value] + ' ' + fmtCount(r.stats[metric.value]),
        r.title,
      ].join(' · ')
    }
    function renderRange() {
      selected.set(repo, [a, b])
      for (const [control, isStart] of [
        [start, true],
        [end, false],
      ]) {
        control.replaceChildren()
        for (const i of valid.slice().reverse()) {
          if (isStart ? i >= b : i <= a) continue
          const r = rows[i]
          control.add(option(i, shortId(r.sha) + ' · ' + r.date + ' · ' + r.title))
        }
        control.value = isStart ? a : b
      }
      left = graphAt(repo, a)
      right = graphAt(repo, b)
      const makeChart = (narrow) =>
        trendChart(repo.name, rows, metric.value, a, b, choose, preview, tests.checked, narrow)
      const svg = makeChart(false)
      chart.replaceChildren(svg, makeChart(true))
      preview(b)
      $('ev-chart-save').onclick = () => {
        const figure = svg.cloneNode(true)
        // Do not embed the tooltip commit messages in an exported figure.
        for (const hit of figure.querySelectorAll('rect[fill="transparent"]')) hit.remove()
        saveComparison(
          repo.name + '-' + shortId(left.rev) + '-' + shortId(right.rev) + '.svg',
          new XMLSerializer().serializeToString(figure),
          'image/svg+xml',
        )
      }
      const before = rows[a].stats,
        after = rows[b].stats
      const issues = left.issues + right.issues
      $('ev-notes').textContent = issues
        ? '两个端点共 ' + issues + ' 条解析或路径提示，依赖可能不完整。'
        : ''
      const summary = $('ev-stats')
      summary.replaceChildren()
      for (const [key, label] of Object.entries(graphLabels)) {
        const item = button('', label, () => {
          metric.value = key
          renderRange()
        })
        item.setAttribute('aria-pressed', String(key === metric.value))
        item.append(el('strong', '', fmtCount(before[key]) + ' → ' + fmtCount(after[key])))
        summary.append(item)
      }
      const slice = range(h.commits, a, b)
      changes = graphChanges(left, right, slice, tests.checked)
      payload = {
        mode,
        name: repo.name,
        includeTests: tests.checked,
        from: left.rev,
        to: right.rev,
        rows,
        changes,
      }
      $('ev-base-map').disabled = !before.files
      $('ev-end-map').disabled = !after.files
      $('ev-previous').disabled = valid.indexOf(b) <= valid.indexOf(a) + 1
      $('ev-next').disabled = b === valid.at(-1)
      renderChanges()
    }
    $('ev-previous').onclick = () => choose(valid[valid.indexOf(b) - 1], false)
    $('ev-next').onclick = () => choose(valid[valid.indexOf(b) + 1], false)
    $('ev-history').onclick = () => historyRange(a, b)
    $('ev-base-map').onclick = () => openMap(left, tests.checked)
    $('ev-end-map').onclick = () => openMap(right, tests.checked)
    $('ev-all').onclick = () => {
      a = valid[0]
      b = valid.at(-1)
      renderRange()
    }
    start.onchange = () => choose(Number(start.value), true)
    end.onchange = () => choose(Number(end.value), false)
    metric.onchange = renderRange
    renderRange()
  }
  function renderChanges() {
    const container = $('ev-changes')
    container.scrollTop = 0
    container.replaceChildren()
    const term = $('ev-query').value.trim().toLowerCase()
    const kind = $('ev-kind').value
    const title = (e) => e.from + ' → ' + e.to
    for (const change of changes) {
      if (kind && kind !== change.kind) continue
      const { old, now } = change
      if (![old, now].some((e) => e && title(e).toLowerCase().includes(term))) continue
      const row = el('div', 'ev-change')
      const name = el('div', '', title(now ?? old))
      if (old && now && title(old) !== title(now))
        name.append(el('small', '', '原路径　' + title(old)))
      row.append(el('span', 'ev-' + change.kind, changeLabels[change.kind]), name)
      for (const [edge, graph, side] of [
        [old, left, '起点'],
        [now, right, '终点'],
      ]) {
        if (!edge) {
          row.append(el('span', '', '—'))
          continue
        }
        const link = button('q-link', side + ' ' + edge.lines.length + ' 处', () =>
          showText(graph, edge.from, edge.lines),
        )
        row.append(link)
      }
      container.append(row)
    }
    $('ev-count').textContent =
      (term || kind ? container.children.length + ' / ' : '') + changes.length + ' 条依赖变化'
    if (!container.children.length)
      container.append(
        el(
          'p',
          'q-note',
          changes.length ? '没有匹配的依赖。' : '两次提交之间没有文件依赖或引用次数变化。',
        ),
      )
  }
  function showText(graph, name, lines = []) {
    const file = graph.files.find((f) => f.name === name)
    const source = versionText(activeRepo(), file).split('\n')
    const panel = $('ev-code')
    $('ev-filename').textContent = shortId(graph.rev) + ' · ' + name
    panel.replaceChildren()
    const marked = new Set(lines)
    source.forEach((line, i) => {
      const item = el('div', marked.has(i + 1) ? 'ev-mark' : '')
      item.append(el('span', '', i + 1), document.createTextNode(line))
      panel.append(item)
    })
    $('ev-source').showModal()
    panel.scrollLeft = 0
    panel.scrollTop = Math.max(0, (lines[0] ?? 1) - 4) * 22
  }
  $('ev-close').onclick = () => $('ev-source').close()
  $('ev-query').oninput = renderChanges
  $('ev-kind').onchange = renderChanges
  $('ev-tests').onchange = () => controls(mode)
  $('ev-compare').onclick = () => controls('compare')
  $('ev-evolve').onclick = () => controls('evolve')
  $('ev-json').onclick = () =>
    saveComparison(
      mode === 'compare' ? 'repositories.json' : payload.name + '-evolution.json',
      JSON.stringify(payload, null, 2),
      'application/json',
    )
  $('compare-tab').onclick = () => controls(mode)
  return {
    showText,
    refresh() {
      $('ev-query').value = ''
      $('ev-kind').value = ''
      controls(mode)
    },
  }
}
