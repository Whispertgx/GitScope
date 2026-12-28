'use strict'
const $ = (id) => document.getElementById(id)
const hosted = $('catalog') ? createSite(JSON.parse($('catalog').textContent)) : null
const repos = hosted?.repos ?? JSON.parse($('data').textContent)
const startParams = hosted && new URLSearchParams(location.search)
let viewReady = false
const publicViews = {
  layout: 'source',
  architecture: 'architecture',
  history: 'history',
  quality: 'quality',
  impact: 'impact',
  evolution: 'compare',
}
function bookmark(view, file, fn, line) {
  if (!viewReady) return
  const params = new URLSearchParams({ repo: repo.name.toLowerCase(), view })
  if (file) params.set('file', file)
  if (line) params.set('line', line)
  if (fn) {
    params.set('fn', fn.name)
    params.set('line', fn.line)
  }
  history.replaceState(null, '', '?' + params)
}
async function withLoading(action) {
  const screen = $('loading')
  screen.hidden = false
  screen.querySelector('strong').textContent = '正在读取公开快照…'
  try {
    await action()
    screen.hidden = true
  } catch (error) {
    console.error(error)
    screen.querySelector('strong').textContent =
      typeof DecompressionStream === 'undefined'
        ? '请升级浏览器或下载离线报告。'
        : '暂时无法打开快照，请检查网络后重试。'
    const retry = button('q-link', '重新载入', () => {
      retry.remove()
      withLoading(action)
    })
    screen.append(retry)
  }
}
const leaf = (path) => path.split('/').at(-1)
const dir = (path) => path.slice(0, path.length - leaf(path).length)
function el(tag, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
function button(cls, label, click) {
  const b = el('button', cls, label)
  b.onclick = click
  return b
}
const languages = {
  py: ['Python', 'Py'],
  js: ['JavaScript', 'JS'],
  ts: ['TypeScript', 'TS'],
  html: ['HTML', '<>'],
  css: ['CSS', '#'],
}
function language(name) {
  const ext = name.split('.').at(-1)
  if (ext.startsWith('htm')) return 'html'
  if (ext.includes('ts')) return 'ts'
  return ext in languages ? ext : 'js'
}
function icon(name) {
  const lang = language(name)
  return el('span', 'icon ' + lang, languages[lang][1])
}

let repo, files, active, trail, selection, mode, visible, edges, routines, current, calls, unknown
const describe = (id) => routines.get(id).name
const at = (fn) => fn.file + ' · L' + fn.line + ':' + fn.column
const routineLabel = (fn) => fn.name + '  ·  L' + fn.line + ':' + fn.column
const tabs = ['whole', 'outline', 'ref', 'unknown', 'imports']
function filter() {
  const lang = $('language').value
  const candidates = repo.files.filter((f) => !lang || language(f.name) === lang)
  $('tests').disabled = candidates.every((f) => f.test)
  if ($('tests').disabled) $('tests').checked = true
  visible = candidates.filter((f) => $('tests').checked || !f.test)
  const names = new Set(visible.map((f) => f.name))
  calls = repo.calls.filter(
    (c) => names.has(routines.get(c.from).file) && names.has(routines.get(c.to).file),
  )
  edges = repo.edges.filter((e) => names.has(e.from) && names.has(e.to))
}
const initial = () => centralFile(visible, edges)
let textMode = false,
  hitPage = 0,
  sourceLine = 0
const hitSize = 40
const linesByFile = new WeakMap()
function linesOf(file) {
  if (!linesByFile.has(file)) linesByFile.set(file, file.source.split('\n'))
  return linesByFile.get(file)
}
function searchMode(text) {
  textMode = text
  $('names-mode').setAttribute('aria-pressed', String(!text))
  $('text-mode').setAttribute('aria-pressed', String(text))
  const input = $('query')
  input.placeholder = text ? '按原文搜索，区分大小写' : '搜索文件或符号'
  input.setAttribute('aria-label', input.placeholder)
  input.focus()
  resetHits()
}
function resetHits() {
  hitPage = 0
  showFiles()
  $('list').scrollTop = 0
}
$('names-mode').onclick = () => searchMode(false)
$('text-mode').onclick = () => searchMode(true)
$('hit-prev').onclick = () => {
  hitPage--
  showFiles()
  $('list').scrollTop = 0
}
$('hit-next').onclick = () => {
  hitPage++
  showFiles()
  $('list').scrollTop = 0
}
function goToLine(file, line, match) {
  if (file !== active || current) visit(file, line, null, false, match)
  else display(match ? 'match' : 'whole', line, match)
  $('proof').scrollIntoView({ block: 'nearest' })
}
function showHits(list, term) {
  const offset = hitPage * hitSize
  const { hits, more } = searchLines(visible, term, offset, hitSize)
  $('matches-info').hidden = false
  $('matches-info').textContent = hits.length
    ? '匹配行 ' + (offset + 1) + '–' + (offset + hits.length) + (more ? ' · 还有更多' : ' · 已到底')
    : '未找到匹配行，注意大小写和筛选范围。'
  for (const hit of hits) {
    const item = button('hit', '', () =>
      goToLine(hit.name, hit.line, { column: hit.column, length: term.length }),
    )
    item.title = hit.name + ' · L' + hit.line
    item.append(el('strong', '', item.title), el('code', '', hit.snippet))
    list.append(item)
  }
  $('hit-pages').hidden = !offset && !more
  $('hit-prev').disabled = !offset
  $('hit-next').disabled = !more
}
function showView(name) {
  if (name !== 'architecture' && restoreMap) restoreMap()
  for (const [tab, panel] of [
    ['explore', 'layout'],
    ['arch-tab', 'architecture'],
    ['timeline', 'history'],
    ['review', 'quality'],
    ['impact-tab', 'impact'],
    ['compare-tab', 'evolution'],
  ]) {
    $(panel).hidden = name !== panel
    $(tab).setAttribute('aria-pressed', String(name === panel))
  }
  if (name === 'layout') {
    wires()
    if (active)
      document.title =
        (current ? describe(current) + ' · ' : '') +
        leaf(active) +
        ' · ' +
        repo.name +
        ' · GitScope'
  }
  if (viewReady) {
    const view =
      name === 'evolution' && !$('ev-evolve-body').hidden ? 'evolution' : publicViews[name]
    bookmark(
      view,
      name === 'layout' ? active : null,
      name === 'layout' ? routines.get(current) : null,
      name === 'layout' ? sourceLine : null,
    )
    if (name !== 'layout')
      document.title =
        document.querySelector('.views [aria-pressed=true]').textContent +
        ' · ' +
        repo.name +
        ' · GitScope'
  }
}
let historyView, inspectFunction, architecture, restoreMap, mapVersion, viewSource
function load(index) {
  restoreMap = null
  const keepComparison = !$('evolution').hidden
  const keepArchitecture = !$('architecture').hidden
  const keepImpact = !$('impact').hidden
  const keepQuality = !$('quality').hidden
  const keepTimeline = !$('history').hidden
  repo = repos[index]
  current = null
  routines = new Map(
    repo.files.flatMap((f) => f.routines.map((fn) => [fn.id, { ...fn, file: f.name }])),
  )
  files = new Map(repo.files.map((f) => [f.name, f]))
  $('rev').textContent = repo.rev.slice(0, 7)
  $('tests').checked = false
  const picker = $('language')
  picker.replaceChildren(new Option('全部语言', ''))
  for (const [lang, [name]] of Object.entries(languages)) {
    const count = repo.files.filter((f) => language(f.name) === lang).length
    if (count) picker.add(new Option(name + ' · ' + count, lang))
  }
  if (picker.options.length === 2) picker.value = picker.options[1].value
  picker.disabled = picker.options.length === 2
  $('query').value = ''
  hitPage = 0
  sourceLine = 0
  filter()
  trail = []
  const tracks = historyTracks(repo.history?.commits ?? [])
  function source(file, line = 0, id = null, column, site = 'impact-site') {
    showView('layout')
    reveal(file, id ? routines.get(id).line : line, id)
    if (column !== undefined) display(site, line, column)
    if (matchMedia('(max-width: 840px)').matches) $(line && !id ? 'proof' : 'map').scrollIntoView()
  }
  viewSource = source
  function initMap(snapshot = repo, includeTests = true) {
    const past = snapshot !== repo
    $('arch-version').hidden = !past
    restoreMap = past ? () => initMap() : null
    if (past) {
      $('arch-version-label').textContent =
        snapshot.name + ' · ' + shortId(snapshot.rev) + ' · 区间快照'
      $('arch-rewind').onclick = () => $('ev-evolve').click()
      $('arch-head').onclick = () => {
        initMap()
        $('arch-tab').click()
      }
    }
    architecture = mountArchitecture({
      $,
      el,
      button,
      repo: snapshot,
      includeTests,
      files: past ? new Map(snapshot.files.map((f) => [f.name, f])) : files,
      groups: dependencyGroups,
      source: past
        ? (file, line) => comparison.showText(snapshot, file, line ? [line] : [])
        : source,
      open: () => showView('architecture'),
      impact: past
        ? null
        : (file, id) => {
            reveal(file, 0, id)
            $('impact-current').click()
          },
    })
  }
  initMap()
  mapVersion = (snapshot, tests) => {
    initMap(snapshot, tests)
    $('arch-tab').click()
  }
  const impact = mountImpact({
    showPath: (...args) => architecture.showPath(...args),
    $,
    el,
    button,
    repo,
    files,
    routines,
    tracks,
    source,
    active: () => ({ name: active, id: current }),
    open: () => {
      showView('impact')
      const kind = $('impact-kind').value
      if (kind !== 'range')
        bookmark(
          'impact',
          $('impact-file').value,
          kind === 'function' ? routines.get($('impact-fn').value) : null,
        )
    },
  })
  historyView = mountHistory({
    impact,
    $,
    el,
    button,
    repo,
    files,
    active: () => active,
    reveal,
    showView,
    tracks,
  })
  inspectFunction = mountQuality({
    $,
    el,
    button,
    repo,
    files,
    tracks,
    open: () => showView('quality'),
    source,
    history: (file) => {
      reveal(file)
      $('file-history').click()
    },
  })
  visit(initial())
  if (keepComparison) comparison.refresh()
  if (keepArchitecture) $('arch-tab').click()
  if (keepImpact) $('impact-tab').click()
  if (keepQuality) $('review').click()
  if (keepTimeline && repo.history?.commits.length) $('timeline').click()
  const dynamic = repo.files.reduce((n, f) => n + f.dynamic, 0)
  const symbols = repo.files.reduce((n, f) => n + f.symbols.length, 0)
  $('stats').textContent =
    repo.name +
    ' · ' +
    repo.rev.slice(0, 7) +
    '（含测试）\n' +
    repo.files.length +
    ' 个文件 · ' +
    repo.edges.length +
    ' 处引用 · ' +
    symbols +
    ' 个符号 · ' +
    repo.calls.length +
    ' 处已定位调用 · ' +
    repo.unresolved.length +
    ' 处未定位调用'
  $('issues').replaceChildren(
    el(
      'p',
      '',
      repo.issues.length +
        ' 条解析或路径提示，' +
        dynamic +
        ' 处动态表达式，' +
        repo.skipped.length +
        ' 个超限或二进制文件。',
    ),
  )
  for (const i of repo.issues) {
    $('issues').append(
      button('symbol', i.file + ' : ' + i.line + ' · ' + i.message, () => {
        $('details').close()
        $('explore').click()
        reveal(i.file, i.line)
      }),
    )
  }
}
function showFiles() {
  const term = $('query').value.trim().toLowerCase()
  const list = $('list')
  list.replaceChildren()
  list.classList.toggle('results', !!term)
  $('total').textContent = visible.length + ' 个文件'
  $('hit-pages').hidden = true
  $('matches-info').hidden = true
  if (textMode && $('query').value) {
    list.classList.add('results')
    showHits(list, $('query').value)
    return
  }
  const sorted = [...visible].sort(
    (a, b) => dir(a.name).localeCompare(dir(b.name)) || a.name.localeCompare(b.name),
  )
  let folder = ''
  for (const f of sorted) {
    const found = term ? f.symbols.filter((s) => s.name.toLowerCase().includes(term)) : []
    const match = f.name.toLowerCase().includes(term)
    if (!match && !found.length) continue
    if (folder !== dir(f.name)) {
      folder = dir(f.name)
      list.append(el('div', 'folder', folder))
    }
    if (match) {
      const item = button('file' + (active === f.name ? ' active' : ''), '', () => visit(f.name))
      item.title = f.name
      item.append(icon(f.name), el('span', '', leaf(f.name)), el('span', 'count', f.symbols.length))
      list.append(item)
    }
    for (const s of found) {
      const item = button('file', '', () => (s.id ? openRoutine(s.id) : visit(f.name, s.line)))
      if (s.name.toLowerCase() === term) item.dataset.exact = 'true'
      const label = el('span', '', s.name)
      label.append(el('span', 'sub', f.name + ' · L' + s.line))
      item.append(el('span', 'icon ts', 'ƒ'), label)
      list.append(item)
    }
  }
  if (!list.children.length) list.append(el('p', 'empty', '没有匹配项，试试文件名或函数名。'))
}

function openRoutine(id) {
  visit(routines.get(id).file, 0, id)
  const top = document.querySelector('.title')
  if (top.getBoundingClientRect().top < 0) top.scrollIntoView()
}
function preferred(f) {
  // Prefer a named function with both incoming and outgoing calls.
  const ranks = new Map()
  for (const { from, to } of calls) {
    for (const [id, side] of [
      [from, 'out'],
      [to, 'in'],
    ]) {
      if (!ranks.has(id)) ranks.set(id, { out: new Set(), in: new Set() })
      ranks.get(id)[side].add(side === 'out' ? to : from)
    }
  }
  let best = -1,
    chosen
  for (const fn of f.routines) {
    const { out, in: incoming } = ranks.get(fn.id) ?? {}
    const score =
      (out?.size || 0) +
      (incoming?.size || 0) +
      (out?.size && incoming?.size ? 3 : 0) +
      (['anonymous', 'module'].includes(fn.kind) ? 0 : 2)
    if (score > best) {
      chosen = fn.id
      best = score
    }
  }
  return chosen
}
function visit(name, line = 0, id = null, back = false, match) {
  if (!back && active && (active !== name || current !== id))
    trail.push({ name: active, id: current })
  active = name
  sourceLine = 0
  historyView.sync(name)
  current = id
  const f = files.get(active)
  if (viewReady && !$('layout').hidden) bookmark('source', name, routines.get(id))
  $('impact-current').textContent = id ? '函数影响 ↗' : '文件影响 ↗'
  $('imports').hidden = !f.imports?.length
  $('imports').textContent = '导入 ' + (f.imports?.length || 0)
  unknown = id ? repo.unresolved.filter((c) => c.from === id) : []
  $('unknown').hidden = !unknown.length
  $('unknown').textContent = '未定位 ' + unknown.length
  $('ref').textContent = id ? '调用位置' : '引用位置'
  $('whole').textContent = id ? '函数定义' : '文件源码'
  $('fileMap').setAttribute('aria-pressed', String(!id))
  $('callMap').setAttribute('aria-pressed', String(!!id))
  $('callMap').disabled = !f.routines.length
  $('callMap').title = f.routines.length ? '查看当前文件中的函数' : '当前文件没有可分析的函数或调用'
  const fn = routines.get(id)
  $('function-quality').hidden = !fn?.complexity
  if (fn?.complexity) {
    $('function-quality').textContent = '复杂度 ' + fn.complexity + ' ↗'
    $('function-quality').onclick = () => inspectFunction(fn)
  }
  $('routine').hidden = !id
  $('routine').replaceChildren()
  if (id) {
    for (const fn of f.routines) $('routine').add(new Option(routineLabel(fn), fn.id))
    $('routine').value = id
  }
  $('map').classList.toggle('calls', !!id)
  $('map').setAttribute('aria-label', id ? '函数直接调用关系' : '文件直接依赖关系')
  $('back').disabled = !trail.length
  $('title').textContent = name
  document.title = (id ? describe(id) + ' · ' : '') + leaf(name) + ' · ' + repo.name + ' · GitScope'
  $('meta').textContent = id
    ? '箭头由调用方指向被调用方'
    : f.lines + ' 行  ·  ' + f.symbols.length + ' 个符号'
  $('trail').replaceChildren(
    el('span', '', trail.length ? '最近访问' : id ? '当前函数' : '当前文件'),
  )
  for (const prev of trail.slice(-4)) {
    const b = button('', prev.id ? describe(prev.id) : leaf(prev.name), () =>
      visit(prev.name, 0, prev.id),
    )
    b.title = prev.id ? at(routines.get(prev.id)) : prev.name
    $('trail').append(b, el('span', '', '/'))
  }
  $('trail').append(el('strong', '', id ? describe(id) : leaf(name)))
  $('trail').scrollLeft = $('trail').scrollWidth
  showFiles()
  const chosen = $('list').querySelector('.active')
  if (chosen) {
    const list = $('list')
    const box = chosen.getBoundingClientRect(),
      area = list.getBoundingClientRect()
    if (box.top < area.top || box.bottom > area.bottom) list.scrollTop += box.top - area.top
    if (box.left < area.left || box.right > area.right) list.scrollLeft += box.left - area.left
  }
  selection = null
  renderMap()
  display(match ? 'match' : line || !selection ? 'whole' : 'ref', line, match)
}
function chip(name) {
  const chip = el('div', 'chip')
  if (current) {
    const label = el('b')
    const full = describe(name)
    const split = full.lastIndexOf('.') + 1
    if (split) label.append(document.createTextNode(full.slice(0, split)), el('wbr'))
    label.append(document.createTextNode(full.slice(split)))
    chip.append(el('span', 'icon', 'ƒ'), label)
    return chip
  }
  const duplicate = visible.some((f) => f.name !== name && leaf(f.name) === leaf(name))
  const label = el('b')
  for (const part of (duplicate ? name : leaf(name)).split(/(?<=[/_-])/)) {
    label.append(document.createTextNode(part), el('wbr'))
  }
  chip.append(icon(name), label)
  return chip
}
function renderMap() {
  const key = current || active
  const center = button('node current', '', () => display(current ? 'whole' : 'outline'))
  center.title = current ? '查看函数定义' : '查看文件符号'
  center.append(
    chip(key),
    el(
      'small',
      '',
      current
        ? at(routines.get(key))
        : files.get(active).lines + ' 行 · ' + files.get(active).symbols.length + ' 个符号',
    ),
  )
  const navigate = (target) => (current ? openRoutine(target) : visit(target))
  $('focus').replaceChildren(center)
  for (const side of ['left', 'right']) {
    const incoming = side === 'left',
      groups = new Map()
    for (const e of current ? calls : edges) {
      if ((incoming ? e.to : e.from) !== key) continue
      const neighbor = incoming ? e.from : e.to
      if (!groups.has(neighbor)) groups.set(neighbor, [])
      groups.get(neighbor).push(e)
    }
    const col = $(side)
    col.replaceChildren()
    $(side + '-label').textContent =
      (current
        ? incoming
          ? '调用它的函数'
          : '它调用的函数'
        : incoming
          ? '引用当前文件'
          : '当前文件引用') +
      '　' +
      groups.size
    if (!groups.size)
      col.append(
        el(
          'div',
          'empty',
          current ? (incoming ? '未找到调用方' : '未定位到被调用函数') : '无直接引用',
        ),
      )
    for (const [name, refs] of groups) {
      const card = el('div', 'node')
      const select = () => {
        selection = { card, refs }
        display('ref')
      }
      const pick = button('pick', '', select)
      const title = current ? describe(name) + ' · ' + at(routines.get(name)) : name
      pick.title = title + (current ? ' · 查看调用位置' : ' · 查看引用位置')
      const info = current
        ? leaf(routines.get(name).file) +
          ' · L' +
          routines.get(name).line +
          (refs.length > 1 ? ' · ' + refs.length + ' 处' : '')
        : refs.length > 1
          ? refs.length + ' 处引用'
          : refs[0].kind + ' · L' + refs[0].line
      pick.append(chip(name), el('small', '', info))
      pick.ondblclick = () => navigate(name)
      const open = button('open', '↗', () => navigate(name))
      open.title = '展开 ' + title
      open.setAttribute('aria-label', open.title)
      card.append(pick, open)
      col.append(card)
      if (!selection) selection = { card, refs }
    }
  }
  const scroll = document.querySelector('.graph-scroll')
  scroll.scrollTop = 0
  for (const side of ['left', 'right']) $(side).scrollTop = 0
}
function wires() {
  const svg = $('wires')
  if (!svg.clientWidth) return
  const bounds = svg.getBoundingClientRect()
  svg.replaceChildren()
  for (const side of ['left', 'right']) {
    const left = side === 'left'
    for (const card of $(side).querySelectorAll('.node')) {
      const a = (left ? card : $('focus')).getBoundingClientRect(),
        b = (left ? $('focus') : card).getBoundingClientRect()
      const box = left ? a : b
      if (box.top + box.height / 2 < bounds.top || box.bottom - box.height / 2 > bounds.bottom)
        continue
      const x = a.right - bounds.left,
        y = a.top + a.height / 2 - bounds.top
      const u = b.left - bounds.left - 3,
        v = b.top + b.height / 2 - bounds.top,
        mid = (x + u) / 2
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      const selected = card.classList.contains('selected')
      path.setAttribute('d', `M${x} ${y} C${mid} ${y} ${mid} ${v} ${u} ${v} m-5 -4 l5 4 -5 4`)
      path.setAttribute('stroke', selected ? '#a2ecc3' : '#577384')
      path.setAttribute('stroke-width', selected ? '2' : '1.3')
      path.setAttribute('fill', 'none')
      svg.append(path)
    }
  }
}
function showImports(proof, f) {
  const labels = {
    local: '仓库内',
    external: '外部或未知',
    missing: '未找到',
    ambiguous: '路径重复',
    namespace: '命名空间',
  }
  for (const item of f.imports) {
    const row = el('div', 'import-row')
    const source = button('symbol', '', () => display('import-site', item.line, item.column))
    const detail = el('span', '', item.text)
    if (item.target) detail.append(el('span', 'sub', item.target))
    source.append(
      el('span', 'tag ' + item.status, labels[item.status]),
      detail,
      el('span', 'count', 'L' + item.line + ':' + item.column),
    )
    row.append(source)
    if (item.target) {
      const open = button('jump', '↗', () => reveal(item.target))
      open.title = '打开 ' + item.target
      open.setAttribute('aria-label', open.title)
      row.append(open)
    }
    proof.append(row)
  }
}
function display(view, line = 0, index = 0) {
  mode = view
  const f = files.get(active),
    proof = $('proof')
  proof.replaceChildren()
  for (const id of tabs) $(id).setAttribute('aria-pressed', String(id === mode))
  $('ref').disabled = !selection
  document.querySelectorAll('.node.selected').forEach((n) => n.classList.remove('selected'))
  const permalink = $('permalink')
  permalink.hidden = !repo.github || ['outline', 'unknown', 'imports'].includes(mode)
  let column
  if (mode === 'imports') {
    showImports(proof, f)
  } else if (mode === 'unknown') {
    proof.append(el('div', 'note', '这些调用未能关联到仓库里的定义。点一行查看原文。'))
    for (const c of unknown) {
      const b = button('symbol', '', () => display('site', c.line, c.column))
      b.append(
        el('span', 'tag', c.kind),
        el('span', '', c.label),
        el('span', 'count', 'L' + c.line + ':' + c.column),
      )
      proof.append(b)
    }
  } else if (mode === 'outline') {
    for (const s of f.symbols) {
      const b = button('symbol', '', () => (s.id ? openRoutine(s.id) : visit(active, s.line)))
      b.append(
        el('span', 'tag', s.kind),
        el('span', '', s.name),
        el('span', 'count', 'L' + s.line + (s.id ? ' →' : '')),
      )
      proof.append(b)
    }
    if (!f.symbols.length) proof.append(el('p', 'empty', '未提取到函数、类或类型定义。'))
  } else {
    const head = el('div', 'codehead')
    let file = f
    if (mode === 'ref') {
      const { card, refs } = selection
      card.classList.add('selected')
      const edge = refs[index]
      file = files.get(current ? routines.get(edge.from).file : edge.from)
      column = edge.column
      line = edge.line
      head.append(
        el(
          'strong',
          '',
          current
            ? file.name + ' · ' + describe(edge.from) + ' → ' + describe(edge.to)
            : edge.from + ' → ' + edge.to,
        ),
      )
      refs.forEach((e, i) =>
        head.append(
          button(
            i === index ? 'active' : '',
            current
              ? (e.kind === 'new' ? 'new · ' : '') + 'L' + e.line + ':' + e.column
              : e.kind + ' · L' + e.line + (e.column ? ':' + e.column : ''),
            () => display('ref', 0, i),
          ),
        ),
      )
    } else {
      if (mode === 'match') {
        column = index.column
      } else if (mode === 'architecture-site') {
        column = index
        head.append(button('active', '← 架构图', () => $('arch-tab').click()))
      } else if (mode === 'impact-site') {
        column = index
        head.append(button('active', '← 影响范围', () => $('impact-tab').click()))
      } else if (mode === 'import-site') {
        column = index
        head.append(button('active', '← 导入', () => display('imports')))
      } else if (mode === 'site') {
        column = index
        head.append(button('active', '← 未定位', () => display('unknown')))
      } else if (current) {
        const fn = routines.get(current)
        line = fn.line
        const lineText = linesOf(f)[line - 1]
        const declaration = f.imports && lineText?.match(/^\s*(?:async\s+)?def\s+/)
        column = declaration ? declaration[0].length + 1 : fn.column
      }
      head.append(
        el('strong', '', active),
        el('span', '', line ? 'L' + line + (column ? ':' + column : '') : f.lines + ' 行'),
      )
    }
    if (repo.github)
      permalink.href =
        'https://github.com/' +
        repo.github +
        '/blob/' +
        repo.rev +
        '/' +
        file.name.split('/').map(encodeURIComponent).join('/') +
        (line ? '#L' + line : '')
    const code = el('div', 'code'),
      lines = el('div', 'lines')
    code.tabIndex = 0
    const all = linesOf(file)
    const [start, end] = sourceWindow(file.lines, line, mode === 'ref')
    if (mode !== 'ref' && file.lines) {
      sourceLine = line
      if (!$('layout').hidden) bookmark('source', active, routines.get(current), line)
      const tools = el('div', 'line-tools')
      if (file.lines > 240) {
        const prev = button('', '上一段', () => goToLine(file.name, start - 239))
        const next = button('', '下一段', () => goToLine(file.name, end + 1))
        prev.disabled = !start
        next.disabled = end === file.lines
        tools.append(prev, el('span', '', start + 1 + '–' + end + ' / ' + file.lines), next)
      }
      const field = el('input')
      field.type = 'number'
      field.min = 1
      field.max = file.lines
      field.placeholder = '行号'
      field.setAttribute('aria-label', '跳到行号')
      field.required = true
      const jump = () => {
        if (field.reportValidity()) goToLine(file.name, field.valueAsNumber)
      }
      field.onkeydown = (e) => {
        if (e.key === 'Enter') jump()
      }
      tools.append(field, button('', '跳转', jump))
      head.append(tools)
    }
    for (let j = start; j < end; j++) {
      const row = el('div', 'line' + (j + 1 === line ? ' mark' : ''))
      row.append(el('span', '', j + 1))
      const text = all[j]
      if (j + 1 === line && column) {
        const start = column - 1
        const token =
          mode === 'match'
            ? text.slice(start, start + index.length)
            : text.slice(start).match(/^[\p{L}\p{N}_$?.]+/u)?.[0] || text.slice(start, start + 1)
        row.append(
          document.createTextNode(text.slice(0, start)),
          el('mark', '', token),
          document.createTextNode(text.slice(start + token.length)),
        )
      } else row.append(document.createTextNode(text))
      lines.append(row)
    }
    code.append(lines)
    proof.append(head, code)
    const mark = code.querySelector('mark')
    if (mark && mark.getBoundingClientRect().right > code.getBoundingClientRect().right)
      code.scrollLeft = mark.getBoundingClientRect().left - code.getBoundingClientRect().left - 80
    if (mode !== 'ref' && line)
      code.scrollTop = (line - start - 4) * parseFloat(getComputedStyle(code).lineHeight)
  }
  wires()
}

repos.forEach((r, i) => $('repo').add(new Option(r.name, i)))
$('repo').onchange = () => {
  const i = Number($('repo').value)
  const activate = () => {
    active = null
    load(i)
  }
  if (hosted && !repos[i].files)
    withLoading(async () => {
      await hosted.ensure(i)
      activate()
    })
  else activate()
}
$('query').oninput = resetHits
$('query').onkeydown = (e) => {
  if (e.isComposing) return
  if (e.key === 'Enter')
    ($('list').querySelector('[data-exact]') ?? $('list').querySelector('button'))?.click()
  if (e.key === 'Escape') {
    $('query').value = ''
    resetHits()
    $('query').blur()
  }
}
document.addEventListener('keydown', (e) => {
  if (
    $('ev-source').open ||
    e.isComposing ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.target.matches('input, textarea, select')
  )
    return
  const target = !$('evolution').hidden
    ? $('ev-query')
    : !$('architecture').hidden
      ? $('arch-search')
      : !$('impact').hidden
        ? $('impact-search')
        : !$('quality').hidden
          ? $('quality-query')
          : $('history').hidden
            ? $('query')
            : $('commit-query')
  if (
    e.key === '/' &&
    !target.disabled &&
    !$('details').open &&
    document.activeElement !== target
  ) {
    e.preventDefault()
    target.focus()
  }
})
function reveal(name, line = 0, id = null) {
  if (!visible.some((f) => f.name === name)) {
    if ($('language').value !== language(name)) $('language').value = ''
    if (files.get(name).test) $('tests').checked = true
    filter()
  }
  visit(name, line, id)
}
function changeFilters() {
  hitPage = 0
  filter()
  const available = new Set(visible.map((f) => f.name))
  trail = trail.filter((n) => available.has(n.name))
  if (!available.has(active)) active = null
  visit(active || initial(), 0, active ? current : null)
}
$('tests').onchange = changeFilters
$('language').onchange = changeFilters
let queuedWires = false
for (const id of ['left', 'right'])
  $(id).addEventListener('scroll', () => {
    if (queuedWires) return
    queuedWires = true
    requestAnimationFrame(() => {
      queuedWires = false
      wires()
    })
  })
$('routine').onchange = () => openRoutine($('routine').value)
$('fileMap').onclick = () => visit(active)
$('callMap').onclick = () => openRoutine(current || preferred(files.get(active)))
$('back').onclick = () => {
  const prev = trail.pop()
  visit(prev.name, 0, prev.id, true)
}
for (const id of tabs) $(id).onclick = () => display(id)
$('about').onclick = () => $('details').showModal()
$('close').onclick = () => $('details').close()
const comparison = mountComparison({
  $,
  el,
  button,
  repos,
  groups: dependencyGroups,
  range: compareRange,
  showView,
  switchRepo: (i) => {
    $('repo').value = i
    $('repo').onchange()
  },
  openMap: (snapshot, tests) => mapVersion(snapshot, tests),
  openSource: (name) => viewSource(name),
  historyRange: (a, b) => historyView.openRange(a, b),
})
async function startSite() {
  const index = Math.max(
    0,
    repos.findIndex((r) => r.name.toLowerCase() === startParams.get('repo')?.toLowerCase()),
  )
  const view = startParams.get('view') || 'architecture'
  if (view === 'compare') await hosted.all()
  else await hosted.ensure(index)
  $('repo').value = index
  load(index)
  const { file, fn, line, missing } = entryFor(repo, startParams)
  if (file) reveal(file.name, fn?.line ?? line, fn?.id)
  viewReady = true
  if (missing) {
    const note = el('div', 'public-note', '此快照中没有找到链接指定的位置。')
    note.append(button('q-link', '关闭', () => note.remove()))
    document.body.append(note)
  }
  const routes = {
    source: 'explore',
    architecture: 'arch-tab',
    history: 'timeline',
    quality: 'review',
    impact: 'impact-current',
    compare: 'ev-compare',
    evolution: 'ev-evolve',
  }
  for (const [id, target] of [
    ['ev-compare', 'compare'],
    ['ev-evolve', 'evolution'],
  ])
    $(id).addEventListener('click', () => bookmark(target))
  if (view === 'quality' && fn?.complexity) inspectFunction(routines.get(fn.id))
  else $(Object.hasOwn(routes, view) ? routes[view] : 'arch-tab').click()
  if (file && ['quality', 'impact'].includes(view)) bookmark(view, file.name, fn)
  for (const id of ['compare-tab', 'ev-compare']) {
    $(id).addEventListener(
      'click',
      (e) => {
        if (repos.every((r) => r.files)) return
        e.stopImmediatePropagation()
        withLoading(async () => {
          await hosted.all()
          $(id).click()
        })
      },
      true,
    )
  }
  if (view === 'source' && file && line) $('proof').scrollIntoView({ block: 'nearest' })
  else if (view === 'source' && file && matchMedia('(max-width: 840px)').matches)
    $('map').scrollIntoView()
}
if (hosted) await withLoading(startSite)
else load(0)
new ResizeObserver(wires).observe($('graph'))

let archSize = ''
new ResizeObserver(
  ([
    {
      contentRect: { width, height },
    },
  ]) => {
    const size = width + 'x' + height
    if (width && height && size !== archSize) {
      archSize = size
      architecture.fit()
    }
  },
).observe($('arch-canvas'))
