// Commits are chronological. The baseline is excluded and the end is included.
export function historyTracks(commits) {
  const tracks = new Map()
  commits.forEach((commit, index) => {
    for (const f of commit.changes) {
      if (!tracks.has(f.track))
        tracks.set(f.track, { id: f.track, names: new Set(), indices: [], add: 0, del: 0 })
      const t = tracks.get(f.track)
      if (f.old) t.names.add(f.old)
      t.names.add(f.path)
      t.path = f.path
      t.deleted = !f.after
      t.indices.push(index)
      t.add += f.add
      t.del += f.del
    }
  })
  return [...tracks.values()].sort(
    (a, b) => b.indices.length - a.indices.length || b.add + b.del - a.add - a.del,
  )
}

export function compareRange(commits, base, end) {
  const groups = new Map()
  for (const c of commits.slice(base + 1, end + 1)) {
    for (const f of c.changes) {
      const first = groups.get(f.track)
      if (!first) groups.set(f.track, { ...f, old: f.old || f.path })
      else
        Object.assign(first, {
          path: f.path,
          after: f.after,
          afterMode: f.afterMode,
          add: first.add + f.add,
          del: first.del + f.del,
          binary: first.binary || f.binary,
        })
    }
  }
  return [...groups.values()].filter((f) => {
    if (!f.before && !f.after) return false
    if (f.before === f.after && f.old === f.path && f.beforeMode === f.afterMode) return false
    f.status = !f.before
      ? 'A'
      : !f.after
        ? 'D'
        : f.old !== f.path
          ? 'R'
          : f.status === 'T'
            ? 'T'
            : 'M'
    return true
  })
}

function splitLines(text) {
  if (!text) return []
  return text.match(/[^\n]*\n|[^\n]+$/g) || []
}

// Strip common ends before computing an LCS. The cell budget limits memory on
// generated files. Replacing the middle is still an exact, non-minimal edit.
export function lineChanges(a, b) {
  const left = splitLines(a),
    right = splitLines(b)
  let i = 0,
    j = 0,
    x = left.length,
    y = right.length
  const rows = []
  const take = (op) => {
    const line = op === '+' ? right[j] : left[i]
    rows.push({ op, line, old: op === '+' ? null : ++i, now: op === '-' ? null : ++j })
  }
  while (i < x && j < y && left[i] === right[j]) take(' ')
  while (x > i && y > j && left[x - 1] === right[y - 1]) {
    x--
    y--
  }
  const offset = i,
    cols = y - j + 1,
    cells = (x - i + 1) * cols
  const coarse = cells > 1500000 && x > i && y > j
  if (coarse || x === i || y === j) {
    while (i < x) take('-')
    while (j < y) take('+')
  } else {
    const grid = new Uint32Array(cells)
    const at = (l, r) => (l - offset) * cols + r - offset
    for (let l = x - 1; l >= i; l--)
      for (let r = y - 1; r >= j; r--) {
        grid[at(l, r)] =
          left[l] === right[r]
            ? 1 + grid[at(l + 1, r + 1)]
            : Math.max(grid[at(l + 1, r)], grid[at(l, r + 1)])
      }
    while (i < x || j < y) {
      if (i < x && j < y && left[i] === right[j]) take(' ')
      else if (i < x && (j === y || grid[at(i + 1, j)] >= grid[at(i, j + 1)])) take('-')
      else take('+')
    }
  }
  while (i < left.length) take(' ')
  return { rows, coarse }
}

export function compactRows(rows) {
  const result = []
  for (let i = 0; i < rows.length; ) {
    if (rows[i].op !== ' ') {
      result.push(rows[i++])
      continue
    }
    let end = i
    while (end < rows.length && rows[end].op === ' ') end++
    const startGap = i + (i === 0 ? 0 : 3),
      endGap = end - (end === rows.length ? 0 : 3)
    if (endGap - startGap > 1) {
      result.push(
        ...rows.slice(i, startGap),
        { skip: endGap - startGap },
        ...rows.slice(endGap, end),
      )
    } else result.push(...rows.slice(i, end))
    i = end
  }
  return result
}

export function mountHistory({
  $,
  el,
  button,
  repo,
  files,
  active,
  reveal,
  showView,
  tracks,
  impact,
}) {
  const data = repo.history
  const commits = data?.commits ?? []
  const byId = new Map(tracks.map((t) => [t.id, t]))
  const live = new Map(tracks.filter((t) => !t.deleted).map((t) => [t.path, t]))
  const label = (c) => c.sha.slice(0, 7)
  const metrics = commits.map((c) =>
    c.changes.reduce((m, f) => ({ add: m.add + f.add, del: m.del + f.del }), { add: 0, del: 0 }),
  )
  const totals = metrics.reduce((m, f) => ({ add: m.add + f.add, del: m.del + f.del }), {
    add: 0,
    del: 0,
  })
  const format = (n) => n.toLocaleString('en-US')
  let end = commits.length - 1,
    base = end - 1,
    track = null,
    chosen = null,
    full = false
  const scale = Math.max(1, ...metrics.map((m) => m.add + m.del))
  const statuses = { A: '新增', D: '删除', M: '修改', R: '改名', T: '类型变更' }
  function switchView(open) {
    showView(open ? 'history' : 'layout')
    if (open) render()
  }
  function fileHistory(path) {
    const t = live.get(path)
    if (t) selectTrack(t)
  }
  function selectTrack(t) {
    track = t
    $('commit-query').value = ''
    $('track').value = t?.id ?? ''
    choose(t ? t.indices.at(-1) : commits.length - 1)
  }
  function counts(node, m) {
    node.append(
      el('span', 'added', '+' + format(m.add)),
      el('span', 'removed', '−' + format(m.del)),
    )
  }
  function choose(i) {
    end = i
    base = i - 1
    chosen = track?.id
    full = false
    switchView(true)
  }
  function option(i) {
    const c = commits[i]
    return new Option(label(c) + ' · ' + c.date + ' · ' + c.title.slice(0, 52), String(i))
  }
  function renderList() {
    const term = $('commit-query').value.toLowerCase().trim()
    const indices = track ? track.indices : commits.map((_, i) => i)
    const list = $('commits')
    list.replaceChildren()
    for (const i of [...indices].reverse()) {
      const c = commits[i]
      const subset = track ? c.changes.filter((f) => f.track === track.id) : c.changes
      if (
        term &&
        ![c.author, c.title, c.sha, c.date, ...subset.flatMap((f) => [f.path, f.old || ''])].some(
          (v) => v.toLowerCase().includes(term),
        )
      )
        continue
      const item = button('commit-item', '', () => choose(i))
      item.setAttribute('aria-pressed', String(i === end))
      const meta = el('div', 'commit-meta')
      meta.append(el('code', '', label(c)), el('time', '', c.date))
      if (c.merge) meta.append(el('span', 'tag', '合并'))
      const foot = el('div', 'commit-meta')
      foot.append(el('span', 'author', c.author))
      if (!c.boundary) counts(foot, track ? subset[0] : metrics[i])
      item.append(meta, el('div', 'subject', c.title || '无标题'), foot)
      list.append(item)
    }
    $('result-count').textContent = list.children.length + ' 次提交'
    if (!list.children.length) list.append(el('p', 'empty', '没有匹配的提交。'))
    const selected = list.querySelector('[aria-pressed=true]')
    if (selected) {
      const box = selected.getBoundingClientRect(),
        area = list.getBoundingClientRect()
      if (box.top < area.top || box.bottom > area.bottom) list.scrollTop += box.top - area.top
    }
  }
  function render() {
    if (!commits.length) return
    const c = commits[end]
    $('track').value = track?.id ?? ''
    $('range-start').replaceChildren()
    if (!commits[0].boundary)
      $('range-start').add(new Option(commits[0].parent?.slice(0, 7) || '空仓库', '-1'))
    for (let i = end - 1; i >= 0; i--) $('range-start').add(option(i))
    $('range-start').disabled = c.boundary
    $('range-start').value = base
    $('range-end').value = end
    $('single').disabled = base === end - 1
    const multi = base !== end - 1
    $('summary').textContent = multi ? end - base + ' 次提交后的净变化' : c.title || '无标题'
    $('byline').textContent = multi
      ? (commits[base] ? label(commits[base]) : commits[0].parent?.slice(0, 7) || '空仓库') +
        ' → ' +
        label(c)
      : c.author + ' · ' + c.date + ' · ' + label(c) + (c.merge ? ' · 合并提交' : '')
    const link = $('commit-link')
    link.hidden = !repo.github || (multi && base === -1 && !commits[0].parent)
    if (repo.github) {
      const parent = commits[base]?.sha ?? commits[0].parent
      link.href =
        'https://github.com/' +
        repo.github +
        (multi && parent ? '/compare/' + parent + '...' + c.sha : '/commit/' + c.sha)
      link.textContent = multi && parent ? 'GitHub 对比 ↗' : 'GitHub 提交 ↗'
    }
    const changes = compareRange(commits, base, end).filter((f) => !track || f.track === track.id)
    $('impact-changes').disabled = !changes.length
    $('impact-changes').onclick = () =>
      impact({
        changes,
        base: commits[base]?.sha ?? commits[0].parent,
        end: c.sha,
        filtered: !!track,
      })
    const selected = changes.find((f) => f.track === chosen) ?? changes[0]
    chosen = selected?.track
    $('which-file').replaceChildren()
    for (const f of changes) {
      const text = statuses[f.status] + ' · ' + (f.status === 'R' ? f.old + ' → ' : '') + f.path
      $('which-file').add(new Option(text, String(f.track)))
    }
    $('which-file').value = chosen
    $('which-file').hidden = !selected
    $('change-count').textContent = c.boundary
      ? '浅克隆边界'
      : changes.length + ' 个文件' + (track ? ' · 已筛选' : '')
    $('open-source').hidden =
      !selected || live.get(selected.path)?.id !== chosen || !files.has(selected.path)
    $('open-source').onclick = () => {
      switchView(false)
      reveal(selected.path)
    }
    $('bars').replaceChildren()
    for (let i = 0; i < commits.length; i++) {
      const m = metrics[i],
        bar = button('bar', '', () => {
          if (track && !track.indices.includes(i)) track = null
          choose(i)
        })
      const title = label(commits[i]) + ' · ' + commits[i].title + ' · +' + m.add + ' −' + m.del
      bar.title = title
      bar.setAttribute('aria-label', title)
      bar.classList.toggle('dim', !!track && !track.indices.includes(i))
      bar.classList.toggle('range', i > base && i <= end)
      bar.setAttribute('aria-pressed', String(i === end))
      for (const [name, n] of [
        ['up', m.add],
        ['down', m.del],
      ]) {
        const part = el('span', name)
        part.style.height = (n ? Math.max(2, (76 * n) / scale) : 0) + 'px'
        bar.append(part)
      }
      $('bars').append(bar)
    }
    const bars = $('bars')
    const activeBar = bars.children[end].getBoundingClientRect()
    const viewport = bars.getBoundingClientRect()
    if (activeBar.left < viewport.left || activeBar.right > viewport.right)
      bars.scrollLeft += activeBar.left - viewport.left - viewport.width / 2
    renderList()
    showDiff(selected, multi, c.boundary)
  }
  function showDiff(f, multi, boundary) {
    const target = $('diff')
    const info = $('diff-count')
    target.replaceChildren()
    target.scrollTop = target.scrollLeft = 0
    info.replaceChildren()
    $('context').hidden = true
    const note = (message) => target.append(el('p', 'diff-note', message))
    if (!f)
      return note(
        boundary
          ? '浅克隆没有此提交之前的版本。'
          : track
            ? '所选文件在这两个版本之间没有变化。'
            : '两个端点之间没有文件差异。',
      )
    if (!multi && !f.binary) counts(info, f)
    if (f.binary) return note('二进制变更，不展示行差异。')
    if (f.before && f.after && f.beforeMode !== f.afterMode)
      note('文件模式 ' + f.beforeMode + ' → ' + f.afterMode)
    if (f.before === f.after)
      return note(f.status === 'R' ? '文件改名，内容未变。' : '文件内容未变。')
    const before = f.before ? data.versions[f.before] : ''
    const after = f.after ? data.versions[f.after] : ''
    if (before === undefined || after === undefined)
      return note('此版本未收录正文。仅保留路径和 Git 变更统计。')
    const { rows, coarse } = lineChanges(before, after)
    if (multi)
      counts(info, {
        add: rows.filter((r) => r.op === '+').length,
        del: rows.filter((r) => r.op === '-').length,
      })
    if (coarse) note('改动范围较大，中间部分按整段替换显示。')
    if (!rows.length) return note('空文件。')
    const compact = compactRows(rows)
    $('context').hidden = compact.length === rows.length
    $('context').textContent = full ? '仅看差异' : '展开上下文'
    $('context').onclick = () => {
      full = !full
      showDiff(f, multi, boundary)
    }
    const lines = el('div', 'diff-lines')
    for (const r of (full ? rows : compact).slice(0, 4000)) {
      if (r.skip) {
        lines.append(el('div', 'gap', '⋯ 省略 ' + r.skip + ' 行未改动的内容'))
        continue
      }
      const line = el('div', r.op === '+' ? 'plus' : r.op === '-' ? 'minus' : 'same')
      line.append(
        el('span', '', r.old ?? ''),
        el('span', '', r.now ?? ''),
        el('b', '', r.op),
        document.createTextNode(
          r.line.replace(/\n$/, '').replace(/\r$/, '␍') +
            (r.line.endsWith('\n') ? '' : '  ↵ 无换行'),
        ),
      )
      lines.append(line)
    }
    target.append(lines)
    if ((full ? rows : compact).length > 4000) note('预览仅显示前 4,000 行。')
  }
  $('explore').onclick = () => switchView(false)
  $('timeline').onclick = () => switchView(true)
  $('timeline').disabled = !commits.length
  $('timeline').title = !data
    ? '生成报告时已关闭历史功能'
    : !commits.length
      ? '历史变更超过收录上限'
      : '按第一父提交查看历史'
  $('file-history').hidden = !commits.length
  $('file-history').onclick = () => fileHistory(active())
  $('commit-query').value = ''
  $('commit-query').oninput = renderList
  $('history').hidden = true
  switchView(false)
  if (commits.length) {
    $('history-dates').textContent =
      commits[0].date === commits.at(-1).date
        ? commits[0].date
        : commits[0].date + ' — ' + commits.at(-1).date
    $('history-info').textContent = commits.length + ' 次主线提交 · ' + tracks.length + ' 个文件'
    $('history-totals').replaceChildren()
    counts($('history-totals'), totals)
    $('scope-note').textContent = [
      '从左到右按提交顺序排列，柱高表示增删行数。',
      data.truncated ? '已截取最近的提交。' : '',
      data.shallow ? '当前为浅克隆。' : '',
      data.omitted ? data.omitted + ' 个历史版本未收录正文。' : '',
    ].join('')
    $('range-end').replaceChildren()
    for (let i = commits.length - 1; i >= 0; i--) $('range-end').add(option(i))
    $('range-end').onchange = () => {
      const next = Number($('range-end').value)
      if (base === end - 1 || next <= base) return choose(next)
      end = next
      full = false
      render()
    }
    $('range-start').onchange = () => {
      base = Number($('range-start').value)
      full = false
      render()
    }
    $('single').onclick = () => choose(end)
    $('track').replaceChildren(new Option('全部文件 · 按修改次数排序', ''))
    for (const t of tracks)
      $('track').add(
        new Option(t.indices.length + ' 次 · ' + t.path + (t.deleted ? '（已删除）' : ''), t.id),
      )
    $('track').onchange = () => selectTrack(byId.get(Number($('track').value)))
    $('which-file').onchange = () => {
      chosen = Number($('which-file').value)
      full = false
      render()
    }
  }
  function openRange(first, last) {
    track = null
    chosen = null
    full = false
    base = first
    end = last
    $('commit-query').value = ''
    switchView(true)
  }
  function sync(name) {
    const t = live.get(name)
    $('file-history').disabled = !t
    $('file-history').textContent = t ? '文件历史 · ' + t.indices.length : '范围内无改动'
  }
  return { sync, openRange }
}
