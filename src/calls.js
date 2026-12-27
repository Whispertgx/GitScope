import traversal from '@babel/traverse'
const traverse = traversal.default

const keyOf = (n) => n?.name ?? n?.value
function member(node) {
  const key = node.key ?? node.property
  return node.computed && key?.type !== 'StringLiteral' ? undefined : keyOf(key)
}
const property = (base, key) => (base != null && key != null ? { base, key } : null)

const decisionKinds = {
  IfStatement: 'if',
  ConditionalExpression: '?:',
  ForStatement: 'for',
  ForOfStatement: 'for…of',
  ForInStatement: 'for…in',
  DoWhileStatement: 'do…while',
  WhileStatement: 'while',
  SwitchCase: 'case',
  CatchClause: 'catch',
  LogicalExpression: null,
}

// Collapse Babel paths into local ids or small import descriptors. Never keep a
// NodePath between files: its scope would retain the entire syntax tree.
export function collectCalls(ast, file, record, locate) {
  const ids = new WeakMap(),
    pending = [],
    exports = new Map()
  const definitions = [],
    sites = []
  const add = (node, name, kind) => {
    const id = file + '#' + record.nextId++
    const { line, column } = node.loc.start
    definitions.push({ id, name: String(name), kind, line, column: column + 1 })
    ids.set(node, id)
    return id
  }
  // A function owns its decisions, never those of a nested callback.
  const owners = []
  const decision = (p) => {
    const fn = owners.at(-1)
    if (!fn) return
    const node = p.node
    if (p.isSwitchCase() && !node.test) return
    if (p.isAssignmentExpression() && !['&&=', '||=', '??='].includes(node.operator)) return
    const kind = node.operator ?? decisionKinds[node.type]
    const point = node.operator ? node.right : node
    fn.decisions.push({ line: point.loc.start.line, kind })
  }
  const top = add(ast.program, '顶层', 'module')
  const link = (spec, key) => {
    const source = spec && locate(spec)
    return source ? { source, key } : null
  }
  function describe(p) {
    const n = p.node,
      parent = p.parent
    if (p.isMethod()) {
      const owner = p.isClassMethod() ? p.parentPath.parentPath : p.parentPath
      const object = owner.node.id?.name ?? owner.parent.id?.name
      const key = member(n)
      if (key) return [object ? object + '.' + key : key, 'method']
    }
    const name =
      parent.type === 'VariableDeclarator'
        ? parent.id.name
        : parent.type === 'ObjectProperty'
          ? member(parent)
          : parent.type === 'AssignmentExpression'
            ? (member(parent.left) ?? parent.left.name)
            : null
    if (name || n.id?.name) return [name || n.id.name, 'function']
    if (parent.type === 'ExportDefaultDeclaration') return ['default', 'function']
    const callee = parent.callee
    const context = callee === n ? '立即执行' : (callee?.name ?? callee?.property?.name)
    return [context ? context + ' · 匿名' : '匿名函数', 'anonymous']
  }
  // Only follow lexical bindings whose value is stable. Parameters and
  // unknown receivers do not fall back to a global name search.
  function target(p, depth = 0) {
    if (!p?.node || depth > 24) return null
    const n = p.node
    const next = (q) => target(q, depth + 1)
    if (ids.has(n)) return ids.get(n)
    if (p.isIdentifier()) {
      const b = p.scope.getBinding(n.name)
      if (!b?.constant) return null
      const def = b.path
      if (
        def.isImportSpecifier() ||
        def.isImportDefaultSpecifier() ||
        def.isImportNamespaceSpecifier()
      ) {
        if (def.parent.importKind === 'type' || def.node.importKind === 'type') return null
        return link(
          def.parent.source.value,
          def.isImportNamespaceSpecifier()
            ? null
            : def.isImportDefaultSpecifier()
              ? 'default'
              : keyOf(def.node.imported),
        )
      }
      if (def.isVariableDeclarator()) {
        const init = next(def.get('init'))
        if (def.node.id.type === 'Identifier') return init
        if (def.node.id.type === 'ObjectPattern') {
          const item = def.node.id.properties.find((prop) => prop.value === b.identifier)
          if (item) return property(init, member(item))
        }
        return null
      }
      if (def.isFunction() || def.isClass()) return next(def)
      return null
    }
    if (p.isThisExpression()) {
      const fn = p.findParent((x) => x.isFunction() && !x.isArrowFunctionExpression())
      if (fn?.isClassMethod()) {
        const cls = next(fn.parentPath.parentPath)
        return fn.node.static ? cls : { instance: cls }
      }
      if (fn?.isObjectMethod()) return next(fn.parentPath)
    }
    if (p.isMemberExpression() || p.isOptionalMemberExpression())
      return property(next(p.get('object')), member(n))
    if (p.isNewExpression()) return { instance: next(p.get('callee')) }
    if (
      p.isCallExpression() &&
      n.callee.name === 'require' &&
      !p.scope.getBinding('require') &&
      n.arguments[0]?.type === 'StringLiteral'
    )
      return link(n.arguments[0].value, 'module.exports')
    if (p.isTSAsExpression() || p.isTSNonNullExpression() || p.isTSTypeAssertion())
      return next(p.get('expression'))
    return null
  }
  const objects = new Map()
  function registerObject(p) {
    const ref = { members: new Map(), methods: new Map() }
    objects.set(p, ref)
    ids.set(p.node, ref)
  }
  function invocation(p) {
    if (
      p.node.callee.type === 'Import' ||
      (p.node.callee.name === 'require' && !p.scope.getBinding('require'))
    )
      return
    pending.push(p)
  }
  const exported = [],
    writes = []
  traverse(ast, {
    Function: {
      enter(p) {
        add(p.node, ...describe(p))
        const fn = definitions.at(-1)
        fn.endLine = p.node.loc.end.line
        fn.decisions = []
        owners.push(fn)
      },
      exit() {
        const fn = owners.pop()
        fn.complexity = 1 + fn.decisions.length
      },
    },
    [Object.keys(decisionKinds).join('|')]: decision,
    Class: registerObject,
    ObjectExpression: registerObject,
    'CallExpression|OptionalCallExpression|NewExpression': invocation,
    'UpdateExpression|UnaryExpression'(p) {
      if (p.isUpdateExpression() || p.node.operator === 'delete') writes.push(p.get('argument'))
    },
    'ExportNamedDeclaration|ExportDefaultDeclaration|AssignmentExpression'(p) {
      if (p.isAssignmentExpression()) {
        decision(p)
        writes.push(p.get('left'))
      }
      exported.push(p)
    },
  })
  for (const [p, ref] of objects) {
    for (const item of p.isClass() ? p.get('body.body') : p.get('properties')) {
      const key = member(item.node)
      const table = p.isClass() && !item.node.static ? ref.methods : ref.members
      if (key == null) {
        if (!p.isClass()) table.clear()
        continue
      }
      if (['get', 'set'].includes(item.node.kind)) table.set(key, null)
      else table.set(key, item.isMethod() ? target(item) : target(item.get('value')))
    }
  }
  // Invalidate directly overwritten members, including writes through a local alias.
  for (const left of writes) {
    if (!left.isMemberExpression()) continue
    const receiver = target(left.get('object'))
    const table = receiver?.members ?? receiver?.instance?.methods
    if (!table) continue
    const key = member(left.node)
    if (key == null) table.clear()
    else table.delete(key)
  }
  for (const p of exported) {
    const n = p.node
    if (p.isAssignmentExpression()) {
      if (
        n.operator !== '=' ||
        !p.parentPath.isExpressionStatement() ||
        !p.parentPath.parentPath.isProgram()
      )
        continue
      const left = n.left
      if (
        left.object?.name === 'module' &&
        member(left) === 'exports' &&
        !p.scope.getBinding('module')
      )
        exports.set('module.exports', target(p.get('right')))
      const viaExports = left.object?.name === 'exports' && !p.scope.getBinding('exports')
      const viaModule =
        left.object?.object?.name === 'module' &&
        member(left.object) === 'exports' &&
        !p.scope.getBinding('module')
      if ((viaExports || viaModule) && member(left)) {
        if (!exports.has('module.exports')) exports.set('module.exports', { members: new Map() })
        exports.get('module.exports')?.members?.set(member(left), target(p.get('right')))
      }
    } else if (p.isExportDefaultDeclaration()) {
      exports.set('default', target(p.get('declaration')))
    } else if (n.exportKind !== 'type') {
      if (n.declaration) {
        for (const name of Object.keys(p.get('declaration').getOuterBindingIdentifiers())) {
          const binding = p.scope.getBinding(name)
          if (!binding?.constant) continue
          const def = binding.path
          exports.set(name, target(def.isVariableDeclarator() ? def.get('id') : def))
        }
      }
      for (const item of p.get('specifiers')) {
        if (item.node.exportKind === 'type' || !item.isExportSpecifier()) continue
        exports.set(
          keyOf(item.node.exported),
          n.source ? link(n.source.value, keyOf(item.node.local)) : target(item.get('local')),
        )
      }
    }
  }
  for (const p of pending) {
    const callee = p.get('callee')
    const source = ids.get(p.getFunctionParent()?.node) ?? top
    const { line, column } = callee.node.loc.start
    const construct = p.isNewExpression()
    const label = callee.isIdentifier() ? callee.node.name : (member(callee.node) ?? '表达式')
    sites.push({
      from: source,
      line,
      column: column + 1,
      kind: construct ? 'new' : 'call',
      label: String(label),
      target: target(callee),
    })
  }
  const callers = new Set(sites.map((s) => s.from))
  for (const fn of definitions) {
    if (fn.kind === 'module' && !callers.has(fn.id)) continue
    record.routines.push(fn)
    if (!['module', 'anonymous'].includes(fn.kind))
      record.symbols.push({
        id: fn.id,
        name: fn.name,
        kind: fn.kind,
        line: fn.line,
        column: fn.column,
      })
  }
  record.sites.push(...sites)
  for (const [key, value] of exports) record.exports.set(key, value)
}

// Named re-exports may form cycles. Resolve one property at a time with a
// bounded budget shared across the entire lookup.
function lookup(value, modules, budget = { left: 64 }) {
  if (!value || --budget.left < 0) return null
  if (typeof value === 'string' || value.members) return value
  const next = (v) => lookup(v, modules, budget)
  if (value.source) {
    const members = modules.get(value.source)
    return value.key == null ? { members } : next(members?.get(value.key))
  }
  if ('instance' in value) return { members: next(value.instance)?.methods }
  const base = next(value.base)
  return next(base?.members?.get(value.key))
}

export function linkCalls(sites, modules) {
  const calls = [],
    unresolved = []
  for (const { target, label, ...site } of sites) {
    const resolved = lookup(target, modules)
    const to =
      site.kind === 'new' && resolved?.methods ? resolved.methods.get('constructor') : resolved
    if (typeof to === 'string') calls.push({ ...site, to })
    else unresolved.push({ ...site, label })
  }
  return { calls, unresolved }
}
