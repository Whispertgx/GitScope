// Keep offsets in the original UTF-16 string. Literal matches include comments
// and strings. Return one hit per line, with one lookahead to enable Next.
export function searchLines(files, query, offset = 0, limit = 40) {
  const hits = []
  if (!query || /[\r\n]/.test(query)) return { hits, more: false }
  for (const { name, source } of files) {
    let cursor = 0,
      line = 1
    while (cursor < source.length) {
      const pos = source.indexOf(query, cursor)
      if (pos < 0) break
      if (offset === 0 && hits.length === limit) return { hits, more: true }
      for (let i = cursor; i < pos; i++) if (source.charCodeAt(i) === 10) line++
      const start = source.lastIndexOf('\n', pos) + 1
      const end = source.indexOf('\n', pos)
      if (offset > 0) offset--
      else
        hits.push({
          name,
          line,
          column: pos - start + 1,
          snippet: source
            .slice(
              Math.max(start, pos - 24),
              Math.min(end < 0 ? source.length : end, pos + query.length + 65),
            )
            .trim(),
        })
      if (end < 0) break
      cursor = end + 1
      line++
    }
  }
  return { hits, more: false }
}

export function sourceWindow(lines, line, ref = false) {
  if (ref) return [Math.max(0, line - 4), Math.min(lines, line + 4)]
  const first = Math.max(0, Math.floor((line - 1) / 240) * 240)
  return [first, Math.min(lines, first + 240)]
}

export function centralFile(files, edges) {
  const ranks = new Map(files.map((f) => [f.name, { in: new Set(), out: new Set() }]))
  for (const { from, to } of edges) {
    ranks.get(from).out.add(to)
    ranks.get(to).in.add(from)
  }
  let best = -1,
    chosen
  for (const [name, { in: incoming, out }] of ranks) {
    const score = 2 * incoming.size * out.size + incoming.size + out.size
    if (score > best) {
      best = score
      chosen = name
    }
  }
  return chosen
}
