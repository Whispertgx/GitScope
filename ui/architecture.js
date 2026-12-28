// Folder IDs end with a slash, so they cannot collide with real file names.
export function foldersOf(file) {
  const result = []
  for (let i = 0; i < file.length; i++) if (file[i] === '/') result.push(file.slice(0, i + 1))
  return result
}

export function architectureModel(repo, expanded, tests) {
  const nodes = new Map(),
    owners = new Map(),
    links = new Map()
  for (const file of repo.files) {
    if (!tests && file.test) continue
    const folder = foldersOf(file.name).find((path) => !expanded.has(path))
    const id = folder ?? file.name
    owners.set(file.name, id)
    if (!nodes.has(id)) nodes.set(id, { id, folder: !!folder, files: [], internal: [] })
    nodes.get(id).files.push(file)
  }
  for (const edge of repo.edges) {
    const from = owners.get(edge.from),
      to = owners.get(edge.to)
    if (!from || !to) continue
    if (from === to) {
      nodes.get(from).internal.push(edge)
      continue
    }
    const key = JSON.stringify([from, to])
    if (!links.has(key)) links.set(key, { from, to, sites: [] })
    links.get(key).sites.push(edge)
  }
  return { nodes, links: [...links.values()], owners }
}

// File routes retain their surrounding graph. A call chain gets one node per
// routine: consecutive calls in the same file must not collapse into a loop.
export function routeModel(path, files) {
  const nodes = new Map(),
    links = []
  for (const { node, via } of path) {
    nodes.set(node.id, { id: node.id, files: [files.get(node.file)], internal: [], step: node })
    if (via) links.push({ from: node.id, to: via.id, sites: via.sites })
  }
  return { nodes, links }
}

export function neighborhood(model, id) {
  const links = model.links.filter((e) => e.from === id || e.to === id)
  const ids = new Set([id, ...links.flatMap((e) => [e.from, e.to])])
  return { nodes: new Map([...model.nodes].filter(([key]) => ids.has(key))), links }
}

const cardWidth = 190,
  cardHeight = 66
// Collapse cycles before ranking the DAG. Longest distance from a source
// determines the column. Barycenter sweeps reduce crossings within each rank.
export function architectureLayout(model, groups) {
  const ids = [...model.nodes.keys()].sort()
  const leader = new Map(ids.map((id) => [id, id]))
  for (const { names } of groups) for (const id of names) leader.set(id, names[0])
  const blocks = new Map(
    [...new Set(leader.values())].map((id) => [id, { rank: 0, pending: 0, next: new Set() }]),
  )
  const adjacent = new Map(ids.map((id) => [id, new Set()]))
  for (const { from, to } of model.links) {
    adjacent.get(from).add(to)
    adjacent.get(to).add(from)
    const a = blocks.get(leader.get(from)),
      b = blocks.get(leader.get(to))
    if (a === b || a.next.has(b)) continue
    a.next.add(b)
    b.pending++
  }
  const queue = [...blocks.values()].filter((b) => !b.pending)
  for (const block of queue) {
    for (const next of block.next) {
      next.rank = Math.max(next.rank, block.rank + 1)
      if (--next.pending === 0) queue.push(next)
    }
  }
  const columns = [],
    alone = [],
    positions = new Map()
  for (const id of ids) {
    if (!adjacent.get(id).size) {
      alone.push(id)
      continue
    }
    const rank = blocks.get(leader.get(id)).rank
    ;(columns[rank] ??= []).push(id)
  }
  const order = new Map()
  function number(column) {
    column.forEach((id, i) => order.set(id, i - (column.length - 1) / 2))
  }
  columns.forEach(number)
  for (let pass = 0; pass < 4; pass++) {
    for (const column of pass % 2 ? [...columns].reverse() : columns) {
      const average = new Map()
      for (const id of column) {
        const neighbors = adjacent.get(id)
        let sum = 0
        for (const other of neighbors) sum += order.get(other)
        average.set(id, sum / neighbors.size)
      }
      column.sort((a, b) => average.get(a) - average.get(b))
      number(column)
    }
  }
  const dy = 110,
    dx = 274
  const height = Math.max(0, ...columns.map((c) => c.length))
  columns.forEach((column, x) =>
    column.forEach((id) => {
      positions.set(id, {
        x: x * dx,
        y:
          (columns.length > 2
            ? Math.floor((height - 1) / 2 + order.get(id))
            : (height - 1) / 2 + order.get(id)) * dy,
      })
    }),
  )
  const width = Math.max(1, columns.length, Math.ceil(Math.sqrt(alone.length)))
  alone.forEach((id, i) =>
    positions.set(id, { x: (i % width) * dx, y: (height + Math.floor(i / width)) * dy }),
  )
  return positions
}

export function graphBounds(positions) {
  const points = [...positions.values()]
  if (!points.length) return { x: 0, y: 0, width: 1, height: 1 }
  const x = Math.min(...points.map((p) => p.x)),
    y = Math.min(...points.map((p) => p.y))
  return {
    x: x - 46,
    y: y - 42,
    width: Math.max(...points.map((p) => p.x)) - x + cardWidth + 92,
    height: Math.max(...points.map((p) => p.y)) - y + cardHeight + 84,
  }
}

const svgNS = 'http://www.w3.org/2000/svg'
function svgTag(name, attrs = {}, text) {
  const item = document.createElementNS(svgNS, name)
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value)
  if (text !== undefined) item.textContent = text
  return item
}
function svgText(x, y, text, fill = '#ecf5f8', size = 14, bold = false) {
  return svgTag(
    'text',
    {
      x,
      y,
      fill,
      'font-size': size,
      'font-family': 'ui-monospace, Menlo, monospace',
      'font-weight': bold ? 600 : 400,
    },
    text,
  )
}
function abbreviate(text, n) {
  return text.length > n ? text.slice(0, n - 8) + '…' + text.slice(-7) : text
}
// Choose horizontal or vertical ranks based on the space available. Keep
// parallel ranks on a grid so long links can pass through the gaps.
export function orientLayout(points, width, height) {
  const rotated = new Map()
  for (const [id, p] of points) rotated.set(id, { x: (p.y / 110) * 246, y: (p.x / 274) * 124 })
  function scale(map) {
    const box = graphBounds(map)
    return Math.min(width / box.width, height / box.height)
  }
  const vertical = scale(rotated) > scale(points) * 1.1
  return { positions: vertical ? rotated : points, vertical }
}

// Work in rank coordinates, transposing the path for vertical layouts.
export function linkCurve(a, b, vertical = false, chain = false) {
  const w = vertical ? cardHeight : cardWidth,
    h = vertical ? cardWidth : cardHeight
  const point = (x, y) => (vertical ? [y, x] : [x, y])
  const [u, p] = point(a.x, a.y),
    [v, q] = point(b.x, b.y)
  const line = (d, x, y) => ({ d, x: vertical ? y : x, y: vertical ? x : y })
  if (Math.abs(u - v) < w + 8) {
    const down = q > p
    const x = u + w / 2,
      y = p + (down ? h : 0),
      end = v + w / 2,
      last = q + (down ? 0 : h),
      mid = (y + last) / 2
    if (chain || Math.abs(p - q) < h + 70) {
      const shift = chain ? 0 : down ? 10 : -10
      return line(
        `M${point(x + shift, y)} C${point(x + shift, mid)} ${point(end + shift, mid)} ${point(end + shift, last)}`,
        (x + end) / 2 + shift,
        mid,
      )
    }
    const side = down ? w : 0,
      bend = down ? 35 : -35
    return line(
      `M${point(u + side, p + h / 2)} C${point(u + side + bend, p + h / 2)} ${point(v + side + bend, q + h / 2)} ${point(v + side, q + h / 2)}`,
      (u + v) / 2 + side + bend * 0.75,
      (p + q + h) / 2,
    )
  }
  const forward = u < v,
    x = u + (forward ? w : 0),
    end = v + (forward ? 0 : w),
    mid = (x + end) / 2
  const y = p + h / 2,
    last = q + h / 2
  if (Math.abs(u - v) > w + 120) {
    const sign = forward ? 1 : -1,
      left = x + sign * 24,
      right = end - sign * 24
    const gap = vertical ? 28 : 22
    const lane = p + (last > y || (last === y && p > 0) ? h + gap : -gap)
    return line(
      `M${point(x, y)} L${point(left, y)} ${point(left, lane)} ${point(right, lane)} ${point(right, last)} ${point(end, last)}`,
      mid,
      lane,
    )
  }
  return line(
    `M${point(x, y)} C${point(mid, y)} ${point(mid, last)} ${point(end, last)}`,
    mid,
    (y + last) / 2,
  )
}

export function mountArchitecture({
  $,
  el,
  button,
  repo,
  files,
  groups,
  open,
  source,
  impact,
  includeTests = true,
}) {
  const canvas = $('arch-canvas'),
    panel = $('arch-detail'),
    query = $('arch-search'),
    tests = $('arch-tests')
  const expanded = new Set(),
    folders = new Set(repo.files.flatMap((f) => foldersOf(f.name)))
  const scene = svgTag('g')
  const defs = svgTag('defs')
  for (const [id, fill] of [
    ['normal', '#7494a7'],
    ['hot', '#9fefc3'],
  ]) {
    const marker = svgTag('marker', {
      id: 'arch-' + id,
      viewBox: '0 0 10 10',
      refX: 10,
      refY: 5,
      markerWidth: 9,
      markerHeight: 9,
      orient: 'auto',
      markerUnits: 'userSpaceOnUse',
    })
    marker.append(svgTag('path', { d: 'M0 0L10 5 0 10Z', fill }))
    defs.append(marker)
  }
  canvas.replaceChildren(defs, scene)
  let model, positions, selected, edge, focus, route, vertical
  let z = 1,
    tx = 0,
    ty = 0
  const nodes = new Map(),
    arcs = []
  const only = $('arch-only')
  tests.checked = includeTests
  tests.disabled = repo.files.every((f) => f.test) || repo.files.every((f) => !f.test)
  query.value = ''
  const folderName = (id) => id.split('/').at(-2) + '/'
  const leafName = (id) => id.split('/').at(-1)
  const isCall = () => !!route?.calls
  const pathMode = () => route && (route.calls || only.checked)
  const titleOf = (n) =>
    n.step && isCall() ? n.step.name + ' · ' + n.step.file + ' L' + n.step.line : n.id
  const pair = (a, b) => JSON.stringify([a, b])

  function transform() {
    scene.setAttribute('transform', 'translate(' + tx + ' ' + ty + ') scale(' + z + ')')
    $('arch-scale').textContent = Math.round(z * 100) + '%'
  }
  function fit() {
    if (!positions || !canvas.clientWidth) return
    const b = graphBounds(positions)
    z = Math.min(1.55, canvas.clientWidth / b.width, canvas.clientHeight / b.height)
    tx = (canvas.clientWidth - b.width * z) / 2 - b.x * z
    ty = (canvas.clientHeight - b.height * z) / 2 - b.y * z
    transform()
  }
  function zoom(factor, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
    const next = Math.min(4, Math.max(0.003, z * factor))
    tx = x - ((x - tx) * next) / z
    ty = y - ((y - ty) * next) / z
    z = next
    transform()
  }
  function center(id) {
    const point = positions.get(id)
    z = Math.max(z, 1)
    tx = canvas.clientWidth / 2 - (point.x + cardWidth / 2) * z
    ty = canvas.clientHeight / 2 - (point.y + cardHeight / 2) * z
    transform()
  }
  function locate(file) {
    clearRoute()
    if (files.get(file).test) tests.checked = true
    for (const folder of foldersOf(file)) expanded.add(folder)
    selected = file
    query.value = ''
    rebuild()
    center(file)
  }
  function clearRoute() {
    if (route) {
      expanded.clear()
      for (const folder of route.previous) expanded.add(folder)
      tests.checked = route.tests
    }
    route = null
    focus = null
    query.value = ''
  }
  function choose(id) {
    selected = id
    edge = null
    query.value = ''
    highlight()
    inspect()
  }
  function selectEdge(link) {
    edge = link
    selected = null
    query.value = ''
    highlight()
    inspect()
  }
  function toggle(folder) {
    clearRoute()
    if (expanded.has(folder)) {
      expanded.delete(folder)
      selected = folder
    } else {
      expanded.add(folder)
      selected = null
    }
    rebuild()
  }
  function rebuild() {
    edge = null
    const base = architectureModel(repo, expanded, tests.checked)
    model = pathMode() ? routeModel(route.path, files) : focus ? neighborhood(base, focus) : base
    if (!model.nodes.has(selected)) selected = null
    const count =
      [...model.nodes.values()].reduce((sum, n) => sum + n.internal.length, 0) +
      model.links.reduce((sum, l) => sum + l.sites.length, 0)
    $('arch-summary').textContent =
      model.nodes.size + ' 个节点 · ' + count + (isCall() ? ' 处调用' : ' 处引用')
    $('arch-exit').hidden = !route && !focus
    $('arch-mode').hidden = !route && !focus
    $('arch-mode').textContent = route
      ? (isCall() ? '函数路径' : '文件路径') + ' · ' + (route.path.length - 1) + ' 层'
      : focus
        ? '相邻节点 · ' + focus
        : ''
    $('arch-only-label').hidden = !route || isCall()
    $('arch-tools').hidden = !!route || !!focus
    query.disabled = !!route || !!focus
    $('arch-expand').disabled = folders.size === 0 || expanded.size === folders.size
    $('arch-collapse').disabled = !expanded.size
    if (pathMode()) {
      positions = new Map()
      vertical = false
      // Fold the chain into rows while keeping every call visible.
      const cols = canvas.clientWidth < 520 ? 2 : 3
      route.path.forEach(({ node }, i) => {
        const row = Math.floor(i / cols)
        positions.set(node.id, {
          x: (row % 2 ? cols - 1 - (i % cols) : i % cols) * 260,
          y: row * 118,
        })
      })
    } else {
      const cycles = groups(
        [...model.nodes.keys()].map((name) => ({ name })),
        model.links,
      )
      const points = architectureLayout(model, cycles)
      const layout = orientLayout(points, canvas.clientWidth, canvas.clientHeight)
      positions = layout.positions
      vertical = layout.vertical
    }
    draw()
    fit()
    inspect()
  }
  function addNode(node) {
    const { id, folder, step } = node
    const g = svgTag('g', {
      'data-card': id,
      role: 'button',
      tabindex: 0,
      'aria-label': titleOf(node),
    })
    const rect = svgTag('rect', {
      width: cardWidth,
      height: cardHeight,
      rx: 9,
      stroke: '#47616e',
      fill: '#233641',
    })
    const name = step && isCall() ? step.name : folder ? folderName(id) : leafName(id)
    const sub = folder
      ? node.files.length + ' 文件 · ' + node.internal.length + ' 内部引用'
      : step && isCall()
        ? leafName(step.file) + ' L' + step.line
        : id.slice(0, -name.length) || '根目录'
    const color = folder ? '#f6cf92' : node.files[0].test ? '#b4c8ff' : '#a6e7ce'
    g.append(svgTag('title', {}, titleOf(node)), rect)
    if (folder)
      g.append(
        svgTag('path', {
          d: 'M14 18h7l3 3h9v12H14Z',
          stroke: color,
          fill: 'none',
          'stroke-width': 1.6,
        }),
      )
    else
      g.append(
        svgText(12, 31, step && isCall() ? 'ƒ' : node.files[0].test ? 'T' : '<>', color, 14, true),
      )
    g.append(
      svgText(40, 30, abbreviate(name, 16), '#f3f8fa', 14, true),
      svgText(14, 51, abbreviate(sub, 23), '#b5cbd5', 11.5),
    )
    const index = route?.steps.get(id)
    if (index !== undefined) {
      g.append(
        svgTag('rect', { x: 158, y: -11, width: 28, height: 19, rx: 6, fill: '#a5eec6' }),
        svgText(163, 3, String(index), '#16372c', 11, true),
      )
    }
    g.onclick = (e) => {
      if (!gesture.dragged() || !e.detail) choose(id)
    }
    g.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        choose(id)
      }
    }
    nodes.set(id, { g, rect })
    scene.append(g)
  }
  function addArc(link) {
    const g = svgTag('g', {
      role: 'button',
      tabindex: 0,
      'aria-label':
        titleOf(model.nodes.get(link.from)) +
        ' → ' +
        titleOf(model.nodes.get(link.to)) +
        ' · ' +
        link.sites.length +
        ' 处',
    })
    const path = svgTag('path', {
      fill: 'none',
      'stroke-width': Math.min(4, 1.6 + Math.log2(link.sites.length) * 0.55),
    })
    const hit = svgTag('path', { fill: 'none', stroke: 'transparent', 'stroke-width': 15 })
    // Straight links have a zero-width or zero-height bounding box without a target.
    const target = svgTag('rect', { x: -16, y: -10, width: 32, height: 20, fill: 'transparent' })
    g.append(svgTag('title', {}, g.getAttribute('aria-label')), hit, path, target)
    let badge
    if (link.sites.length > 1) {
      badge = svgTag('g')
      const label = svgText(0, 4, String(link.sites.length), '#c0d8e4', 11)
      label.setAttribute('text-anchor', 'middle')
      badge.append(
        svgTag('rect', {
          x: -16,
          y: -10,
          width: 32,
          height: 20,
          rx: 6,
          fill: '#16262f',
          stroke: '#506571',
        }),
        label,
      )
    }
    g.onclick = (e) => {
      if (!gesture.dragged() || !e.detail) selectEdge(link)
    }
    g.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        selectEdge(link)
      }
    }
    arcs.push({ g, link, path, hit, target, badge })
    scene.append(g)
  }
  function move(id) {
    const p = positions.get(id)
    nodes.get(id).g.setAttribute('transform', 'translate(' + p.x + ' ' + p.y + ')')
  }
  function connect(arc) {
    const { from, to } = arc.link
    const { d, x, y } = linkCurve(positions.get(from), positions.get(to), vertical, pathMode())
    arc.path.setAttribute('d', d)
    arc.hit.setAttribute('d', d)
    const midpoint = 'translate(' + x + ' ' + y + ')'
    arc.target.setAttribute('transform', midpoint)
    arc.badge?.setAttribute('transform', midpoint)
  }
  function draw() {
    scene.replaceChildren()
    nodes.clear()
    arcs.length = 0
    // A count badge stays above crossing strokes, even when a link is dimmed.
    for (const link of model.links) addArc(link)
    for (const arc of arcs)
      if (arc.badge) {
        scene.append(arc.badge)
        arc.badge.setAttribute('pointer-events', 'none')
      }
    for (const n of model.nodes.values()) {
      addNode(n)
      move(n.id)
    }
    arcs.forEach(connect)
    highlight()
  }
  function highlight() {
    const lit = new Set([selected])
    const attenuate = !!(selected || edge || route)
    for (const { g, link, path, badge } of arcs) {
      const hot = route
        ? edge === link || route.links.has(pair(link.from, link.to))
        : edge === link || link.from === selected || link.to === selected
      if (hot) {
        lit.add(link.from)
        lit.add(link.to)
      }
      path.setAttribute('stroke', hot ? '#9fefc3' : '#7494a7')
      path.setAttribute('marker-end', hot ? 'url(#arch-hot)' : 'url(#arch-normal)')
      g.setAttribute('opacity', attenuate && !hot ? 0.22 : 1)
      badge?.setAttribute('opacity', attenuate && !hot ? 0.35 : 1)
    }
    for (const [id, { g, rect }] of nodes) {
      const current = id === selected
      const hot = current || route?.steps.has(id)
      g.setAttribute('opacity', attenuate && !lit.has(id) && !hot ? 0.38 : 1)
      g.setAttribute('aria-pressed', String(current))
      rect.setAttribute('fill', hot ? '#20483f' : '#233641')
      rect.setAttribute('stroke', hot ? '#a5eec6' : '#47616e')
      rect.setAttribute('stroke-width', current ? 2.5 : 1.2)
    }
  }
  function section(title) {
    panel.append(el('h3', '', title))
  }
  function action(label, handler) {
    return button('q-link', label, handler)
  }
  function row(title, detail, handler) {
    const b = button('a-item', '', handler)
    b.append(el('strong', '', title))
    if (detail) b.append(el('small', '', detail))
    panel.append(b)
  }
  function sites(entries) {
    section(entries.length + (isCall() ? ' 处调用' : ' 处引用'))
    for (const e of entries) {
      const file = isCall() ? model.nodes.get(e.from).step.file : e.from
      const to = isCall() ? model.nodes.get(e.to).step.name : e.to
      row(file + ' · L' + e.line + (e.column ? ':' + e.column : ''), e.kind + ' → ' + to, () =>
        source(file, e.line, null, e.column ?? 0, 'architecture-site'),
      )
    }
  }
  function inspect() {
    panel.replaceChildren()
    panel.scrollTop = 0
    const term = query.value.trim().toLowerCase()
    if (term) {
      const hits = repo.files.filter((f) => f.name.toLowerCase().includes(term))
      section(hits.length + ' 个匹配文件')
      for (const f of hits) row(f.name, f.test ? '测试文件' : '', () => locate(f.name))
      return
    }
    if (edge) {
      panel.append(
        el(
          'h2',
          '',
          titleOf(model.nodes.get(edge.from)) + ' → ' + titleOf(model.nodes.get(edge.to)),
        ),
      )
      sites(edge.sites)
      return
    }
    const node = model.nodes.get(selected)
    if (!node) {
      panel.append(el('h2', '', route ? '影响路径' : repo.name))
      if (route) {
        panel.append(
          el(
            'p',
            'q-note',
            '从 0 开始，按序号查看影响路径。箭头从调用方或引用方指向它依赖的节点。',
          ),
        )
        for (const [i, { node: n }] of route.path.entries())
          row(i + ' · ' + titleOf(model.nodes.get(n.id)), null, () => {
            choose(n.id)
            center(n.id)
          })
        panel.append(action('返回影响范围', () => $('impact-tab').click()))
        return
      }
      panel.append(el('p', 'q-note', '箭头指向被引用方。点连线查看引用位置，点目录查看文件。'))
      const ranked = new Map([...model.nodes.keys()].map((id) => [id, 0]))
      for (const link of model.links) ranked.set(link.to, ranked.get(link.to) + link.sites.length)
      section('当前节点 · 按被引用次数')
      for (const [id, n] of [...ranked].sort((a, b) => b[1] - a[1]))
        row(id, n + ' 处外部引用', () => {
          choose(id)
          center(id)
        })
      return
    }
    panel.append(el('h2', '', titleOf(node)))
    const actions = el('div', 'a-actions')
    panel.append(actions)
    if (node.folder) {
      actions.append(action('展开目录', () => toggle(node.id)))
    } else {
      const file = node.files[0].name
      const fn = isCall() ? node.step.id : undefined
      actions.append(action('查看源码 ↗', () => source(file, node.step?.line, fn)))
      if (impact) actions.append(action('分析影响 ↗', () => impact(file, fn)))
    }
    if (!route) {
      const parent = foldersOf(node.id.replace(/\/$/, '')).at(-1)
      if (parent) actions.append(action('收起 ' + parent, () => toggle(parent)))
      if (!focus)
        actions.append(
          action('只看相邻', () => {
            focus = selected
            rebuild()
          }),
        )
    }
    function links(incoming) {
      const items = model.links.filter((e) => (incoming ? e.to : e.from) === node.id)
      if (!items.length) return
      section(
        (isCall() ? (incoming ? '调用它' : '它调用') : incoming ? '引用它' : '它引用') +
          ' · ' +
          items.length,
      )
      for (const link of items.sort((a, b) => b.sites.length - a.sites.length)) {
        const other = model.nodes.get(incoming ? link.from : link.to)
        row(titleOf(other), link.sites.length + ' 处 · 查看位置', () => selectEdge(link))
      }
    }
    links(true)
    links(false)
    if (node.folder) {
      section('目录文件 · ' + node.files.length)
      for (const file of node.files) row(file.name, null, () => locate(file.name))
    }
    if (node.internal.length) sites(node.internal)
  }
  function showPath(path, kind) {
    open()
    clearRoute()
    const previous = new Set(expanded),
      includeTests = tests.checked
    tests.checked = true
    only.checked = false
    selected = null
    route = {
      path,
      previous,
      tests: includeTests,
      calls: kind === 'function',
      steps: new Map(),
      links: new Set(),
    }
    path.forEach(({ node, via }, i) => {
      route.steps.set(node.id, i)
      if (via) route.links.add(pair(node.id, via.id))
      if (!route.calls) for (const folder of foldersOf(node.file)) expanded.add(folder)
    })
    rebuild()
  }
  const gesture = canvasGesture(canvas, {
    zoom,
    clear: () => choose(null),
    begin: (id) => (id ? { ...positions.get(id) } : { x: tx, y: ty }),
    shift: (dx, dy) => {
      tx += dx
      ty += dy
      transform()
    },
    translate: (id, origin, dx, dy) => {
      if (!id) {
        tx = origin.x + dx
        ty = origin.y + dy
        transform()
        return
      }
      positions.set(id, { x: origin.x + dx / z, y: origin.y + dy / z })
      move(id)
      for (const arc of arcs) if (arc.link.from === id || arc.link.to === id) connect(arc)
    },
  })
  canvas.onkeydown = (e) => {
    const directions = {
      ArrowLeft: [50, 0],
      ArrowRight: [-50, 0],
      ArrowUp: [0, 50],
      ArrowDown: [0, -50],
    }
    if (Object.hasOwn(directions, e.key)) {
      e.preventDefault()
      tx += directions[e.key][0]
      ty += directions[e.key][1]
      transform()
    } else if (e.key === '+' || e.key === '=') zoom(1.25)
    else if (e.key === '-') zoom(0.8)
    else if (e.key === '0') fit()
    else if (e.key === 'Escape') choose(null)
  }
  $('arch-in').onclick = () => zoom(1.25)
  $('arch-out').onclick = () => zoom(0.8)
  $('arch-fit').onclick = fit
  $('arch-reset').onclick = rebuild
  $('arch-expand').onclick = () => {
    for (const folder of folders) expanded.add(folder)
    selected = null
    rebuild()
  }
  $('arch-collapse').onclick = () => {
    expanded.clear()
    selected = null
    rebuild()
  }
  $('arch-exit').onclick = () => {
    clearRoute()
    selected = null
    rebuild()
  }
  only.onchange = () => {
    selected = null
    rebuild()
  }
  tests.onchange = () => {
    selected = null
    rebuild()
  }
  query.oninput = inspect
  query.onkeydown = (e) => {
    if (e.key === 'Enter' && query.value.trim() && !e.isComposing)
      panel.querySelector('button')?.click()
    if (e.key === 'Escape') {
      query.value = ''
      inspect()
    }
  }
  $('arch-tab').onclick = () => {
    open()
    if (!model) rebuild()
  }
  $('arch-export').onclick = () => {
    const box = graphBounds(positions)
    const svg = svgTag('svg', {
      width: box.width,
      height: box.height,
      viewBox: [box.x, box.y, box.width, box.height].join(' '),
    })
    const content = scene.cloneNode(true)
    content.removeAttribute('transform')
    for (const item of content.querySelectorAll('[tabindex]')) {
      for (const attr of ['tabindex', 'role', 'aria-pressed', 'data-card'])
        item.removeAttribute(attr)
    }
    svg.append(
      svgTag('title', {}, repo.name + ' · ' + repo.rev),
      defs.cloneNode(true),
      svgTag('rect', { ...box, fill: '#15242e' }),
      content,
    )
    const link = el('a', '')
    link.href = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }),
    )
    link.download = repo.name + '-' + repo.rev.slice(0, 7) + '-architecture.svg'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return { showPath, fit }
}

export function canvasGesture(canvas, { zoom, clear, begin, shift, translate }) {
  const pointers = new Map()
  let drag
  function point(e) {
    const r = canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  function pinch() {
    const [a, b] = pointers.values()
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      d: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
    }
  }
  let moved = false
  canvas.onpointerdown = (e) => {
    if (e.button !== 0 || pointers.size >= 2) return
    const p = point(e)
    pointers.set(e.pointerId, p)
    if (pointers.size === 2) {
      drag = null
      moved = true
      canvas.setPointerCapture(e.pointerId)
      return
    }
    moved = false
    const id = e.target.closest('[data-card]')?.getAttribute('data-card')
    drag = { ...p, id, origin: begin(id) }
  }
  canvas.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return
    const p = point(e)
    if (pointers.size === 2) {
      const before = pinch()
      pointers.set(e.pointerId, p)
      const after = pinch()
      zoom(after.d / before.d, before.x, before.y)
      shift(after.x - before.x, after.y - before.y)
      return
    }
    pointers.set(e.pointerId, p)
    if (!drag) return
    const dx = p.x - drag.x,
      dy = p.y - drag.y
    if (!moved && Math.hypot(dx, dy) < 4) return
    if (!moved) canvas.setPointerCapture(e.pointerId)
    moved = true
    translate(drag.id, drag.origin, dx, dy)
  }
  canvas.onpointerleave = (e) => {
    if (!canvas.hasPointerCapture(e.pointerId)) pointers.delete(e.pointerId)
  }
  canvas.onpointerup = canvas.onpointercancel = (e) => {
    pointers.delete(e.pointerId)
    drag = null
  }
  canvas.onlostpointercapture = (e) => {
    // A touch may transfer its implicit capture from a child to the canvas.
    if (e.target === canvas) canvas.onpointercancel(e)
  }
  canvas.onclick = (e) => {
    if (!moved && e.target === canvas) clear()
  }
  canvas.onwheel = (e) => {
    e.preventDefault()
    const p = point(e)
    zoom(Math.exp(-Math.sign(e.deltaY) * 0.14), p.x, p.y)
  }

  return { dragged: () => moved }
}
