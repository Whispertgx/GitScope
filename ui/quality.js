// Tarjan's stack holds each file until its whole strongly connected component
// is known. Keep the actual internal edges so every result has a source line.
export function dependencyGroups(files, edges) {
  const graph = new Map(files.map((f) => [f.name, []]))
  for (const edge of edges) {
    if (graph.has(edge.to)) graph.get(edge.from)?.push(edge)
  }
  const order = new Map(),
    low = new Map(),
    stack = [],
    active = new Set(),
    groups = []
  function visitFile(name) {
    order.set(name, order.size)
    low.set(name, order.get(name))
    stack.push(name)
    active.add(name)
    for (const { to } of graph.get(name)) {
      if (!order.has(to)) {
        visitFile(to)
        low.set(name, Math.min(low.get(name), low.get(to)))
      } else if (active.has(to)) low.set(name, Math.min(low.get(name), order.get(to)))
    }
    if (low.get(name) !== order.get(name)) return
    const members = new Set()
    let member
    do {
      member = stack.pop()
      active.delete(member)
      members.add(member)
    } while (member !== name)
    const names = [...members].sort()
    const refs = names.flatMap((n) => graph.get(n).filter((e) => members.has(e.to)))
    if (refs.length) groups.push({ names, refs })
  }
  for (const name of graph.keys()) if (!order.has(name)) visitFile(name)
  return groups.sort((a, b) => b.names.length - a.names.length || b.refs.length - a.refs.length)
}

export function qualityIndex(repo, tracks, tests) {
  const files = repo.files.filter((f) => tests || !f.test)
  const changes = new Map(tracks.filter((t) => !t.deleted).map((t) => [t.path, t.indices.length]))
  const functions = []
  for (const file of files) {
    const touches = repo.history?.commits.length ? (changes.get(file.name) ?? 0) : null
    for (const fn of file.routines) {
      if (fn.kind === 'module' || !fn.complexity) continue
      const span = fn.endLine - fn.line + 1
      functions.push({
        ...fn,
        file: file.name,
        span,
        touches,
        hotspot: fn.complexity > 10 && touches >= 3,
      })
    }
  }
  return { functions, groups: dependencyGroups(files, repo.edges) }
}

const qualityBands = [
  [1, 5],
  [6, 10],
  [11, 20],
  [21, Infinity],
]
export function qualityRows(functions, term, band, sort) {
  const [min, max] = qualityBands[band] ?? [1, Infinity]
  const query = term.toLowerCase().trim()
  return functions
    .filter(
      (f) =>
        f.complexity >= min &&
        f.complexity <= max &&
        (band !== 'hot' || f.hotspot) &&
        (band !== 'long' || f.span > 60) &&
        (f.file + ' ' + f.name).toLowerCase().includes(query),
    )
    .sort(
      (a, b) =>
        b[sort] - a[sort] ||
        b.complexity - a.complexity ||
        b.span - a.span ||
        a.file.localeCompare(b.file) ||
        a.line - b.line,
    )
}

export function mountQuality({ $, el, button, repo, files, tracks, open, source, history }) {
  const tests = $('quality-tests'),
    query = $('quality-query'),
    sort = $('quality-sort')
  let index,
    band = 'all',
    selected,
    page = 0
  const pageSize = 50
  const hasHistory = !!repo.history?.commits.length
  tests.checked = tests.disabled = repo.files.every((f) => f.test)
  query.value = ''
  sort.value = 'complexity'
  sort.querySelector('[value="touches"]').disabled = !hasHistory
  const panel = $('quality-detail'),
    list = $('quality-list')
  function chooseBand(value) {
    band = band === value ? 'all' : value
    page = 0
    render()
  }
  function rebuild() {
    index = qualityIndex(repo, tracks, tests.checked)
    page = 0
    render()
  }
  function overview() {
    const { functions, groups } = index
    const nav = $('quality-bands')
    nav.replaceChildren()
    function filterButton(key, label, count) {
      const b = button('q-filter', '', () => chooseBand(key))
      b.append(el('span', '', label), el('strong', '', count))
      b.setAttribute('aria-pressed', String(band === key))
      nav.append(b)
      return b
    }
    filterButton('all', '全部函数', functions.length)
    for (const [i, [min, max]] of qualityBands.entries()) {
      const count = functions.filter((f) => f.complexity >= min && f.complexity <= max).length
      const b = filterButton(i, min + (isFinite(max) ? '–' + max : '+'), count)
      const bar = el('i', '')
      bar.style.width = (100 * count) / Math.max(1, functions.length) + '%'
      b.append(bar)
    }
    filterButton('long', '超过 60 行', functions.filter((f) => f.span > 60).length)
    if (hasHistory) filterButton('hot', '频繁改动', functions.filter((f) => f.hotspot).length)
    filterButton('cycles', '循环依赖组', groups.length)
    $('quality-scope').textContent = hasHistory
      ? '「频繁改动」只列出复杂度超过 10 的函数，且所在文件在最近 ' +
        repo.history.commits.length +
        ' 次主线提交中至少改过 3 次。'
      : '没有可用的提交历史，仅显示当前版本的静态指标。'
  }
  function render() {
    overview()
    const cycles = band === 'cycles'
    const rows = cycles
      ? index.groups.filter((g) =>
          g.names.some((name) => name.toLowerCase().includes(query.value.trim().toLowerCase())),
        )
      : qualityRows(index.functions, query.value, band, sort.value)
    sort.hidden = cycles
    query.placeholder = cycles ? '搜索循环中的文件' : '搜索函数或文件'
    $('quality-count').textContent = rows.length + (cycles ? ' 组' : ' 个函数')
    $('quality-labels').hidden = cycles
    $('quality-pages').hidden = rows.length <= pageSize
    $('quality-page').textContent = page + 1 + ' / ' + Math.ceil(rows.length / pageSize)
    $('quality-prev').disabled = page === 0
    $('quality-next').disabled = (page + 1) * pageSize >= rows.length
    const visible = rows.slice(page * pageSize, (page + 1) * pageSize)
    const key = (row) => (cycles ? row.names : row.id)
    const current = visible.find((r) => key(r) === selected) ?? visible[0]
    list.replaceChildren()
    list.scrollTop = 0
    if (!current) {
      panel.replaceChildren()
      list.append(
        el(
          'p',
          'empty',
          query.value.trim()
            ? '没有匹配的结果。'
            : cycles
              ? '当前范围内没有检测到循环依赖。'
              : '当前范围内没有符合条件的函数。',
        ),
      )
      return
    }
    function select(row, b) {
      selected = key(row)
      for (const item of list.children) item.setAttribute('aria-pressed', String(item === b))
      panel.replaceChildren()
      panel.scrollTop = 0
      if (cycles) showGroup(row)
      else showFunction(row)
    }
    for (const row of visible) {
      const b = button(cycles ? 'q-group' : 'q-row', '', () => select(row, b))
      const label = el('span', 'q-path')
      if (cycles) {
        label.append(
          el('strong', '', row.names.length + ' 个文件 · ' + row.refs.length + ' 处组内引用'),
          el('small', '', row.names.join(' · ')),
        )
      } else {
        label.append(el('strong', '', row.name), el('small', '', row.file + ' · L' + row.line))
      }
      b.append(label)
      if (!cycles)
        b.append(
          el('b', row.complexity > 10 ? 'q-high' : '', row.complexity),
          el('span', '', row.span),
          el('span', '', row.touches ?? '—'),
        )
      list.append(b)
    }
    const activeItem = list.children[visible.indexOf(current)]
    select(current, activeItem)
    if (activeItem.offsetTop + activeItem.offsetHeight > list.clientHeight)
      list.scrollTop = activeItem.offsetTop
  }
  function showGroup(group) {
    panel.append(
      el('h2', '', '循环依赖 · ' + group.names.length + ' 个文件'),
      el('p', 'q-note', '组内任意两个文件都能沿引用路径到达对方。点一行查看发起引用的位置。'),
    )
    for (const ref of group.refs) {
      const b = button('q-site', '', () => source(ref.from, ref.line))
      b.append(
        el('span', '', ref.from + ' · L' + ref.line),
        el('code', '', ref.kind + ' → ' + ref.to),
      )
      panel.append(b)
    }
  }
  function showFunction(fn) {
    const actions = el('div', 'row')
    actions.append(button('q-link', '函数定义 ↗', () => source(fn.file, 0, fn.id)))
    if (fn.touches)
      actions.append(button('q-link', '文件历史 · ' + fn.touches + ' ↗', () => history(fn.file)))
    panel.append(
      el('h2', '', fn.name),
      el('code', 'q-note', fn.file + ' · L' + fn.line + '–' + fn.endLine),
      actions,
    )
    const title = el('div', 'q-formula')
    title.append(
      el('strong', '', '圈复杂度 ' + fn.complexity),
      el('span', '', '入口 1 + 判断 ' + fn.decisions.length),
    )
    panel.append(title)
    if (!fn.decisions.length) {
      panel.append(el('p', 'q-note', '函数体内没有计入复杂度的判断。'))
      return
    }
    const lines = files.get(fn.file).source.split('\n')
    const groups = new Map()
    for (const { line, kind } of fn.decisions) {
      if (!groups.has(line)) groups.set(line, [])
      groups.get(line).push(kind)
    }
    for (const [line, kinds] of [...groups].sort((a, b) => a[0] - b[0])) {
      const b = button('q-site', '', () => source(fn.file, line))
      b.title = lines[line - 1]?.trim() ?? ''
      const meta = el('span', 'row')
      meta.append(
        el('span', '', 'L' + line + ' · ' + kinds.join('  ')),
        el('b', '', '+' + kinds.length),
      )
      b.append(meta, el('code', '', lines[line - 1]?.trim()))
      panel.append(b)
    }
  }
  $('review').onclick = () => {
    open()
    if (!index) rebuild()
  }
  tests.onchange = rebuild
  query.oninput = sort.onchange = () => {
    page = 0
    render()
  }
  $('quality-prev').onclick = () => {
    page--
    render()
  }
  $('quality-next').onclick = () => {
    page++
    render()
  }

  return (fn) => {
    if (files.get(fn.file).test) tests.checked = true
    selected = fn.id
    band = 'all'
    query.value = fn.name
    index = qualityIndex(repo, tracks, tests.checked)
    const rows = qualityRows(index.functions, query.value, band, sort.value)
    page = Math.floor(
      Math.max(
        0,
        rows.findIndex((row) => row.id === fn.id),
      ) / pageSize,
    )
    open()
    render()
  }
}
