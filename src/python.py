"""Index a batch of committed Python sources. No project imports or evaluation."""

import ast
import json
import sys
from dataclasses import dataclass, field


@dataclass(eq=False)
class Scope:
    parent: object = None
    owner: str = ""
    class_name: str = ""
    names: dict = field(default_factory=dict)

    def bind(self, name, value=None):
        # Multiple writes lose precision. Do not guess which branch ran.
        if name in self.names and self.names[name] != value:
            value = None
        self.names[name] = value

    def lookup(self, name):
        scope = self
        while scope is not None:
            if name in scope.names:
                return scope.names[name]
            scope = scope.parent
        return None


@dataclass(frozen=True)
class Module:
    name: str


@dataclass(frozen=True)
class Attribute:
    base: object
    name: str


@dataclass(frozen=True)
class Expression:
    scope: Scope
    node: ast.AST


@dataclass(frozen=True)
class Instance:
    cls: Scope


def module_name(path):
    parts = path[:-3].split("/")
    if parts[0] == "src" and len(parts) > 1:
        parts.pop(0)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


class Project:
    def __init__(self, sources):
        self.paths = {}
        self.packages = set()
        self.scopes = {}
        for path in sources:
            name = module_name(path)
            if name:
                self.paths[name] = None if name in self.paths else path
                self.scopes[path] = Scope()
                parts = name.split(".")
                for end in range(1, len(parts)):
                    self.packages.add(".".join(parts[:end]))
        self.edges = []
        self.issues = []
        self.sites = []

    def resolve(self, ref, remaining=48):
        """Follow lazy bindings after all modules have been scanned."""
        if remaining <= 0 or ref is None:
            return None

        def follow(value):
            return self.resolve(value, remaining - 1)

        if isinstance(ref, Expression):
            scope, node = ref.scope, ref.node
            if isinstance(node, ast.Name):
                return follow(scope.lookup(node.id))
            if isinstance(node, ast.Attribute):
                return follow(Attribute(Expression(scope, node.value), node.attr))
            if isinstance(node, ast.Call):
                cls = follow(Expression(scope, node.func))
                if isinstance(cls, Scope):
                    return Instance(cls)
            return None
        if isinstance(ref, Attribute):
            base = follow(ref.base)
            if isinstance(base, Module):
                path = self.paths.get(base.name)
                if path and ref.name in self.scopes[path].names:
                    return follow(self.scopes[path].names[ref.name])
                child = base.name + "." + ref.name
                if self.paths.get(child) or child in self.packages:
                    return Module(child)
            if isinstance(base, Instance):
                base = base.cls
            if isinstance(base, Scope):
                return follow(base.names.get(ref.name))
            return None
        return ref

    def link(self):
        calls, unresolved = [], []
        for site, ref, label in self.sites:
            target = self.resolve(ref)
            if isinstance(target, Scope):
                target = self.resolve(target.names.get("__init__"))
                site["kind"] = "new"
            if isinstance(target, str):
                calls.append({**site, "to": target})
            else:
                unresolved.append({**site, "label": label})
        return calls, unresolved


def decisions(body):
    """Count decisions in this body only, preserving the source of each point."""
    points = []
    pending = list(body)
    kinds = {
        ast.If: "if",
        ast.IfExp: "if…else",
        ast.For: "for",
        ast.AsyncFor: "async for",
        ast.While: "while",
        ast.ExceptHandler: "except",
    }

    def add(node, kind):
        points.append(dict(line=node.lineno, kind=kind))

    while pending:
        node = pending.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
            continue
        if type(node) in kinds:
            add(node, kinds[type(node)])
        elif isinstance(node, ast.BoolOp):
            for operand in node.values[1:]:
                add(operand, "and" if isinstance(node.op, ast.And) else "or")
        elif isinstance(node, ast.comprehension):
            add(node.target, "for")
            for condition in node.ifs:
                add(condition, "if")
        elif isinstance(node, ast.match_case):
            # A bare capture or wildcard cannot fail.
            if not (isinstance(node.pattern, ast.MatchAs) and node.pattern.pattern is None):
                add(node.pattern, "case")
            if node.guard:
                add(node.guard, "if")
        pending.extend(ast.iter_child_nodes(node))
    return sorted(points, key=lambda point: point["line"])


class Index(ast.NodeVisitor):
    def __init__(self, project, path, text):
        self.project = project
        self.path = path
        self.lines = text.split("\n")
        self.scope = project.scopes.setdefault(path, Scope())
        self.routines = []
        self.symbols = []
        self.imports = []
        self.top = path + "#top"
        self.scope.owner = self.top

    def position(self, node):
        # CPython uses UTF-8 bytes. The browser indexes strings by UTF-16 units.
        prefix = self.lines[node.lineno - 1].encode()[: node.col_offset].decode()
        return {"line": node.lineno, "column": len(prefix.encode("utf-16-le")) // 2 + 1}

    def import_item(self, node, item, base, relative):
        name = item.name
        is_from = isinstance(node, ast.ImportFrom)
        module = base if is_from else name
        full = module + "." + name if is_from and module else name
        paths = self.project.paths
        submodule = is_from and base and full in paths
        destination = full if submodule else module
        path = paths.get(destination)
        line = item.lineno
        spec = "." * node.level + (node.module or "") if is_from else name
        status = "local" if path else "external"
        if destination in paths and not path:
            status = "ambiguous"
        elif not path and relative and destination not in self.project.packages:
            status = "missing"
        elif not path and destination in self.project.packages:
            status = "namespace"
        if status in ("ambiguous", "missing"):
            message = "模块路径不唯一 " if status == "ambiguous" else "未定位相对导入 "
            self.project.issues.append(dict(file=self.path, line=line, message=message + spec))
        if path and path != self.path:
            self.project.edges.append(
                {
                    "from": self.path,
                    "to": path,
                    "spec": spec,
                    **self.position(item),
                    "kind": "from" if is_from else "import",
                }
            )
        caption = f"from {spec} import {name}" if is_from else f"import {name}"
        if item.asname:
            caption += " as " + item.asname
        self.imports.append(dict(text=caption, status=status, target=path, **self.position(item)))
        if name == "*":
            return
        if is_from:
            ref = Module(full) if submodule else Attribute(Module(module), name)
            local = item.asname or name
        else:
            ref = Module(name if item.asname else name.split(".")[0])
            local = item.asname or name.split(".")[0]
        self.scope.bind(local, ref if status in ("local", "namespace") else None)

    def visit_Import(self, node):
        for item in node.names:
            self.import_item(node, item, "", False)

    def visit_ImportFrom(self, node):
        base = node.module or ""
        if node.level:
            package = module_name(self.path).split(".")
            if not self.path.endswith("/__init__.py"):
                package.pop()
            if node.level > len(package) or not package[0]:
                base = ""
            else:
                root = package[: len(package) + 1 - node.level]
                base = ".".join(root + ([base] if base else []))
        for item in node.names:
            self.import_item(node, item, base, bool(node.level))

    def visit_ClassDef(self, node):
        for expr in [*node.decorator_list, *node.bases, *node.keywords]:
            self.visit(expr)
        outer = self.scope
        cls = Scope(outer, outer.owner, node.name)
        outer.bind(node.name, cls)
        self.symbols.append(dict(name=node.name, kind="class", **self.position(node)))
        self.scope = cls
        for statement in node.body:
            self.visit(statement)
        self.scope = outer

    def function(self, node, name, body):
        outer = self.scope
        args = node.args
        for expr in [*getattr(node, "decorator_list", []), *args.defaults, *args.kw_defaults]:
            if expr is not None:
                self.visit(expr)
        identifier = f"{self.path}#{len(self.routines)}"
        kind = "method" if outer.class_name else "function"
        if isinstance(node, ast.AsyncFunctionDef):
            kind = "async " + kind
        label = f"{outer.class_name}.{name}" if name and outer.class_name else name
        routine = dict(
            id=identifier,
            name=label or "lambda",
            kind=kind if name else "anonymous",
            **self.position(node),
        )
        points = decisions(body)
        self.routines.append(
            dict(routine, endLine=node.end_lineno, complexity=1 + len(points), decisions=points)
        )
        if name:
            self.symbols.append(routine)
            outer.bind(name, identifier)
        # A method's unqualified names bypass the containing class dictionary.
        self.scope = Scope(outer.parent if outer.class_name else outer, identifier)
        positional = args.posonlyargs + args.args
        for arg in [*positional, *args.kwonlyargs, args.vararg, args.kwarg]:
            if arg:
                self.scope.bind(arg.arg)
        decorators = {d.id for d in getattr(node, "decorator_list", []) if isinstance(d, ast.Name)}
        if (
            outer.class_name
            and positional
            and "staticmethod" not in decorators
            and not isinstance(node, ast.Lambda)
        ):
            self.scope.names[positional[0].arg] = (
                outer if "classmethod" in decorators else Instance(outer)
            )
        for statement in body:
            self.visit(statement)
        self.scope = outer

    def visit_FunctionDef(self, node):
        self.function(node, node.name, node.body)

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Lambda(self, node):
        self.function(node, None, [node.body])

    def visit_ExceptHandler(self, node):
        if node.name:
            self.scope.bind(node.name)
        self.generic_visit(node)

    def visit_Name(self, node):
        if isinstance(node.ctx, (ast.Store, ast.Del)):
            self.scope.bind(node.id)

    def visit_Assign(self, node):
        if (
            len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name)
            and isinstance(node.value, ast.Lambda)
        ):
            self.function(node.value, node.targets[0].id, [node.value.body])
            return
        self.visit(node.value)
        for target in node.targets:
            if isinstance(target, ast.Name):
                self.scope.bind(target.id, Expression(self.scope, node.value))
            else:
                self.visit(target)

    def visit_AnnAssign(self, node):
        if node.value and isinstance(node.target, ast.Name):
            self.visit(node.value)
            self.scope.bind(node.target.id, Expression(self.scope, node.value))
        else:
            self.generic_visit(node)

    def visit_ListComp(self, node):
        outer = self.scope
        local = Scope(outer, outer.owner)
        for generator in node.generators:
            self.visit(generator.iter)
            self.scope = local
            self.visit(generator.target)
            for condition in generator.ifs:
                self.visit(condition)
        if isinstance(node, ast.DictComp):
            self.visit(node.key)
            self.visit(node.value)
        else:
            self.visit(node.elt)
        self.scope = outer

    visit_SetComp = visit_GeneratorExp = visit_DictComp = visit_ListComp

    def visit_Call(self, node):
        func = node.func
        site = {"from": self.scope.owner, "kind": "call", **self.position(func)}
        label = getattr(func, "id", getattr(func, "attr", "表达式"))
        self.project.sites.append((site, Expression(self.scope, func), label))
        self.generic_visit(node)


def analyze(sources, imports_only=False):
    project = Project(sources)
    files = {}
    for path, text in sources.items():
        index = Index(project, path, text)
        start = len(project.sites)
        try:
            tree = ast.parse(text, filename=path)
            if imports_only:
                # Resolve imports against this revision without retaining function
                # bodies, call sites or symbol data for older snapshots.
                for node in ast.walk(tree):
                    if isinstance(node, (ast.Import, ast.ImportFrom)):
                        index.visit(node)
                continue
            index.visit(tree)
        except (SyntaxError, ValueError, RecursionError) as exc:
            project.issues.append(
                dict(
                    file=path,
                    line=getattr(exc, "lineno", None) or 1,
                    message=getattr(exc, "msg", str(exc)),
                )
            )
        if any(site["from"] == index.top for site, _, _ in project.sites[start:]):
            index.routines.insert(
                0, dict(id=index.top, name="顶层", kind="module", line=1, column=1)
            )
        files[path] = dict(symbols=index.symbols, routines=index.routines, imports=index.imports)
    if imports_only:
        project.edges.sort(key=lambda e: (e["from"], e["line"], e["column"]))
        return dict(edges=project.edges, issues=project.issues)
    calls, unresolved = project.link()
    return dict(
        files=files, calls=calls, unresolved=unresolved, edges=project.edges, issues=project.issues
    )


if __name__ == "__main__":
    if sys.version_info < (3, 10):
        sys.exit("Python 3.10+ required")
    result = analyze(json.loads(sys.stdin.buffer.read()), "--imports-only" in sys.argv)
    print(json.dumps(result, ensure_ascii=False))
