import { collectCalls, linkCalls } from './calls.js'
import { parse as parseJS } from '@babel/parser'
import { parse as parseHTML } from 'parse5'
import path from 'node:path/posix'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const extensions = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts']
export const supported = (file) =>
  [...extensions, '.html', '.htm', '.css', '.py'].includes(path.extname(file))
const string = (node) =>
  node?.type === 'StringLiteral'
    ? node.value
    : node?.type === 'TemplateLiteral' && !node.expressions.length
      ? node.quasis[0].value.cooked
      : null

// Record only literal references. No module loading or expression evaluation.
function script(code, file, startLine, record, locate, startColumn) {
  const plugins = []
  if (/\.[cm]?tsx?$/.test(file)) plugins.push('typescript')
  if (/\.[jt]sx?$/.test(file)) plugins.push('jsx')
  const ast = parseJS(code, {
    sourceType: 'unambiguous',
    startLine,
    startColumn,
    plugins,
    attachComment: false,
  })
  if (locate) collectCalls(ast, file, record, locate)
  const stack = [ast.program]
  while (stack.length) {
    const n = stack.pop()
    const line = n.loc.start.line
    const add = (node, kind, url = false) => {
      const spec = string(node)
      if (spec) record.references.push({ spec, line: node.loc.start.line, kind, url })
      else record.dynamic++
    }
    const symbol = (name, kind) => {
      if (name) record.symbols.push({ name, kind, line })
    }
    switch (n.type) {
      case 'ImportDeclaration':
        add(n.source, n.importKind === 'type' ? 'import type' : 'import')
        break
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
        if (n.source) add(n.source, 'export')
        break
      case 'ImportExpression':
        add(n.source, 'import()')
        break
      case 'CallExpression':
        if (n.callee.type === 'Import') add(n.arguments[0], 'import()')
        if (n.callee.type === 'Identifier') {
          if (n.callee.name === 'require') add(n.arguments[0], 'require')
          if (n.callee.name === 'importScripts')
            n.arguments.forEach((a) => add(a, 'importScripts', true))
        }
        break
      case 'NewExpression':
        if (['Worker', 'SharedWorker'].includes(n.callee.name)) {
          const a = n.arguments[0]
          const base = a?.type === 'NewExpression' && a.callee.name === 'URL' && a.arguments[1]
          const relative = base?.object?.type === 'MetaProperty' && base.property?.name === 'url'
          add(relative ? a.arguments[0] : a, n.callee.name, true)
        }
        break
      case 'ClassDeclaration':
        symbol(n.id?.name, 'class')
        break
      case 'TSInterfaceDeclaration':
        symbol(n.id.name, 'interface')
        break
      case 'TSTypeAliasDeclaration':
        symbol(n.id.name, 'type')
        break
    }
    for (const value of Object.values(n)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type && child.loc) stack.push(child)
      } else if (value?.type && value.loc) stack.push(value)
    }
  }
}

function extract(name, source, locate) {
  const record = {
    nextId: 0,
    routines: [],
    sites: [],
    exports: new Map(),
    references: [],
    symbols: [],
    dynamic: 0,
    errors: [],
  }
  const read = (code, line, column = 0) => {
    try {
      script(code, name, line, record, locate, column)
    } catch (e) {
      record.errors.push({ line: e.loc?.line || line, message: e.message })
    }
  }
  if (/\.html?$/.test(name)) {
    const stack = [parseHTML(source, { sourceCodeLocationInfo: true })]
    while (stack.length) {
      const node = stack.pop()
      if (node.childNodes)
        for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
      if (!['script', 'link'].includes(node.tagName)) continue
      const attrs = Object.fromEntries(node.attrs.map((a) => [a.name, a.value]))
      const loc = node.sourceCodeLocation
      const linked = node.tagName === 'link'
      if (linked && !attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet')) continue
      if (
        !linked &&
        attrs.type &&
        !/^(module|(text|application)\/(java|ecma)script)$/i.test(attrs.type)
      )
        continue
      const key = linked ? 'href' : 'src'
      if (attrs[key]) {
        record.references.push({
          spec: attrs[key],
          kind: linked ? 'stylesheet' : 'script',
          line: loc.attrs[key].startLine,
          url: true,
        })
      } else if (!linked && loc.endTag) {
        read(
          source.slice(loc.startTag.endOffset, loc.endTag.startOffset),
          loc.startTag.endLine,
          loc.startTag.endCol - 1,
        )
      }
    }
  } else if (!name.endsWith('.css')) read(source, 1)
  record.references.sort((a, b) => a.line - b.line)
  record.symbols.sort((a, b) => a.line - b.line)
  return record
}

function resolve(from, ref, files) {
  const spec = ref.spec.split(/[?#]/)[0]
  if (!spec || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(spec)) return null
  if (!ref.url && !spec.startsWith('.') && !spec.startsWith('/')) return null
  const raw = spec.startsWith('/')
    ? path.normalize(spec).slice(1)
    : path.join(path.dirname(from), spec)
  const alternatives = [raw]
  if (!ref.url) {
    for (const ext of extensions) alternatives.push(raw + ext)
    for (const ext of extensions) alternatives.push(path.join(raw, 'index' + ext))
    if (/\.[cm]?js$/.test(raw))
      alternatives.push(raw.replace(/js$/, 'ts'), raw.replace(/js$/, 'tsx'))
  }
  return alternatives.find((file) => files.has(file)) ?? false
}

function pythonIndex(sources, importsOnly = false) {
  const entries = [...sources].filter(([file]) => file.endsWith('.py'))
  if (!entries.length) return null
  const executable =
    process.env.GITSCOPE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const script = fileURLToPath(new URL('./python.py', import.meta.url))
  try {
    const args = ['-I', '-S', '-B', '-X', 'utf8', script]
    if (importsOnly) args.push('--imports-only')
    const result = execFileSync(executable, args, {
      timeout: importsOnly ? 15000 : 60000,
      input: JSON.stringify(Object.fromEntries(entries)),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 96 * 1024 * 1024,
    })
    return JSON.parse(result)
  } catch (error) {
    const detail = error.stderr?.trim() || error.message
    if (error.code === 'ENOENT' || detail.includes('Python 3.10+ required'))
      throw Error('分析 .py 文件需要 Python 3.10+。可用 GITSCOPE_PYTHON 指定解释器。\n' + detail)
    throw Error('Python 分析器运行失败。\n' + detail)
  }
}

export function analyze(sources) {
  const python = pythonIndex(sources)
  const files = [],
    edges = [],
    issues = []
  const sites = [],
    modules = new Map()
  for (const [name, source] of sources) {
    const py = python?.files[name]
    const record = py ?? extract(name, source, (spec) => resolve(name, { spec }, sources))
    const { symbols, dynamic = 0, routines } = record
    if (!py) {
      modules.set(name, record.exports)
      sites.push(...record.sites)
      for (const error of record.errors) issues.push({ file: name, ...error })
      for (const ref of record.references) {
        const to = resolve(name, ref, sources)
        if (to === false)
          issues.push({ file: name, line: ref.line, message: '未定位本地文件 ' + ref.spec })
        else if (to) edges.push({ from: name, to, line: ref.line, kind: ref.kind, spec: ref.spec })
      }
    }
    files.push({
      name,
      symbols,
      routines,
      dynamic,
      ...(py ? { imports: py.imports } : {}),
      source,
      lines: source.split('\n').length - Number(source.endsWith('\n')),
      test: testPath(name),
    })
  }
  const linked = linkCalls(sites, modules)
  if (!python) return { files, edges, issues, ...linked }
  return {
    files,
    edges: edges.concat(python.edges),
    issues: issues.concat(python.issues),
    calls: linked.calls.concat(python.calls),
    unresolved: linked.unresolved.concat(python.unresolved),
  }
}

export const testPath = (name) =>
  /(^|\/)(test_.*|.*_test|conftest)\.py$/.test(name) ||
  /(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\./.test(name)

// Keep literal references, not resolved edges. An unchanged import can point
// somewhere different when a sibling module appears, disappears or moves.
export function referenceIndex() {
  const literals = new Map()
  let previous, python, pythonUnavailable
  return (sources, ids) => {
    const key = JSON.stringify([...ids].filter(([name]) => name.endsWith('.py')))
    if (key !== previous) {
      if (pythonUnavailable && key !== '[]') return { gap: pythonUnavailable }
      try {
        python = pythonIndex(sources, true)
      } catch (error) {
        pythonUnavailable = error.message.includes('Python 3.10+')
          ? '历史源码需要 Python 3.10+'
          : '历史 Python 解析未完成'
        return { gap: pythonUnavailable }
      }
      previous = key
    }
    const edges = [...(python?.edges ?? [])]
    let issues = python?.issues.length ?? 0
    for (const [name, text] of sources) {
      if (name.endsWith('.py')) continue
      const hash = ids.get(name) + path.extname(name)
      if (!literals.has(hash)) {
        const { references, errors } = extract(name, text)
        literals.set(hash, { references, errors })
      }
      const record = literals.get(hash)
      issues += record.errors.length
      for (const ref of record.references) {
        const to = resolve(name, ref, sources)
        if (to === false) issues++
        else if (to) edges.push({ from: name, to, line: ref.line, kind: ref.kind })
      }
    }
    return { edges, issues }
  }
}
