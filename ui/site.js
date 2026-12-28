// Public demo only. URL parameters select known records, never fetch targets.
export function findEntries(entries, query) {
  const words = query.trim().toLowerCase().split(/\s+/)
  if (!words[0]) return []
  const matches = []
  for (const entry of entries) {
    const [name, file, symbol] = entry
    const label = (symbol ?? file.split('/').at(-1)).toLowerCase()
    const text = [name, file, symbol].join(' ').toLowerCase()
    if (!words.every((w) => text.includes(w))) continue
    const score = words.some((w) => label === w)
      ? 0
      : words.some((w) => label.startsWith(w))
        ? 1
        : words.some((w) => label.includes(w))
          ? 2
          : 3
    matches.push({ entry, score })
  }
  return matches
    .sort((a, b) => a.score - b.score)
    .slice(0, 30)
    .map((m) => m.entry)
}
function lookup() {
  const entries = JSON.parse(document.getElementById('lookup-data').textContent)
  const field = document.getElementById('lookup'),
    list = document.getElementById('matches')
  let selected = 0
  function highlight(i) {
    const n = list.children.length
    if (!n) return
    selected = (i + n) % n
    for (const [j, item] of [...list.children].entries())
      item.classList.toggle('selected', j === selected)
    if (i !== 0 || list.scrollTop) list.children[selected].scrollIntoView({ block: 'nearest' })
  }
  function update() {
    list.replaceChildren()
    list.hidden = !field.value.trim()
    if (list.hidden) return
    for (const [name, file, fn, line] of findEntries(entries, field.value)) {
      const a = document.createElement('a')
      const params = new URLSearchParams({ repo: name.toLowerCase(), view: 'source', file })
      if (fn) {
        params.set('fn', fn)
        params.set('line', line)
      }
      a.href = 'explore.html?' + params
      a.textContent = fn ?? file.split('/').at(-1)
      const meta = document.createElement('small')
      meta.textContent = name + ' · ' + file + (fn ? ' · L' + line : '')
      a.append(meta)
      list.append(a)
    }
    if (!list.children.length) {
      const p = document.createElement('p')
      p.textContent = '没有匹配项，试试文件名或函数名。'
      list.append(p)
    }
    highlight(0)
  }
  field.oninput = field.onfocus = update
  field.onkeydown = (e) => {
    if (e.isComposing) return
    if (e.key === 'Escape') {
      list.hidden = true
      field.blur()
      return
    }
    if (list.hidden) return
    if (e.key === 'Enter') list.children[selected]?.click()
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      highlight(selected + (e.key === 'ArrowDown' ? 1 : -1))
    }
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== field) {
      e.preventDefault()
      field.focus()
    }
  })
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search')) list.hidden = true
  })
}
if (typeof document !== 'undefined' && document.getElementById('lookup')) lookup()

export function entryFor(repo, params) {
  const file = repo.files.find((f) => f.name === params.get('file'))
  const line = Number(params.get('line'))
  const valid = !params.has('line') || (Number.isInteger(line) && line > 0 && line <= file?.lines)
  const fn = file?.routines.find(
    (r) =>
      r.name === params.get('fn') && (!params.has('line') || r.line === Number(params.get('line'))),
  )
  return {
    file,
    fn,
    line: valid && !params.has('fn') ? line : 0,
    missing: (!valid && !fn) || (params.has('file') && !file) || (params.has('fn') && !fn),
  }
}

export async function readSnapshot(response, filename) {
  if (!filename.endsWith('.gz')) return response.json()
  const bytes = new Uint8Array(await response.arrayBuffer())
  // A host may already have applied Content-Encoding: gzip.
  if (bytes[0] !== 31 || bytes[1] !== 139) return JSON.parse(new TextDecoder().decode(bytes))
  if (typeof DecompressionStream === 'undefined') throw Error('需要支持 gzip 解压的浏览器')
  const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(decoded).json()
}

export function createSite(catalog, fetcher = fetch) {
  const repos = catalog.slice()
  const pending = new Map()
  async function ensure(index) {
    if (repos[index].files) return repos[index]
    const meta = catalog[index]
    if (!pending.has(index)) {
      const task = fetcher(meta.filename)
        .then(async (response) => {
          if (!response.ok) throw Error('HTTP ' + response.status)
          const r = await readSnapshot(response, meta.filename)
          if (
            r.name !== meta.name ||
            r.rev !== meta.rev ||
            !r.files?.length ||
            !Array.isArray(r.edges)
          )
            throw Error('快照版本不匹配')
          repos[index] = r
          return r
        })
        .finally(() => pending.delete(index))
      pending.set(index, task)
    }
    return pending.get(index)
  }
  const all = () => Promise.all(repos.map((_, i) => ensure(i)))
  return { repos, ensure, all }
}
