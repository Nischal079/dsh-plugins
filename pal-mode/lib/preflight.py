#!/usr/bin/env python3
"""PAL preflight: parse and inspect programs without executing them.

Reads ``{"program": "...", "verifier": "..."}`` from stdin and reports syntax,
top-level imports, structural AST digests, and result-contract hints. This
process runs trusted code only; the submitted programs are parsed as data.

The structural digest renames local identifiers and function/class names so a
renamed copy of the primary program is detectable, while attribute names and
constants (which carry semantics) remain.
"""

import ast
import hashlib
import importlib.util
import json
import sys


class Normalize(ast.NodeTransformer):
    def visit_Name(self, node):
        node.id = "_"
        return node

    def visit_arg(self, node):
        node.arg = "_"
        return node

    def visit_FunctionDef(self, node):
        node.name = "_"
        self.generic_visit(node)
        return node

    def visit_AsyncFunctionDef(self, node):
        node.name = "_"
        self.generic_visit(node)
        return node

    def visit_ClassDef(self, node):
        node.name = "_"
        self.generic_visit(node)
        return node


def inspect(source):
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        return {
            "ok": False,
            "syntax": {
                "message": str(error.msg),
                "line": error.lineno,
                "column": error.offset,
            },
        }

    imports = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.add(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0 and node.module:
                imports.add(node.module.split(".")[0])
            elif node.level > 0:
                imports.add("(relative)")

    import_report = []
    for name in sorted(imports):
        if name in ("(relative)", "__future__"):
            import_report.append({"name": name, "available": True})
            continue
        stdlib = name in getattr(sys, "stdlib_module_names", set())
        available = stdlib
        if not available:
            try:
                available = importlib.util.find_spec(name) is not None
            except Exception:
                available = False
        import_report.append({"name": name, "available": bool(available), "stdlib": stdlib})

    normalized = Normalize().visit(ast.parse(source))
    dumped = ast.dump(normalized, annotate_fields=False, include_attributes=False)
    digest = hashlib.sha256(dumped.encode("utf-8")).hexdigest()

    strings = [node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str)]
    joined = "\n".join(strings)
    return {
        "ok": True,
        "syntax": None,
        "imports": import_report,
        "digest": digest,
        "lines": source.count("\n") + 1,
        "chars": len(source),
        "mentions_result": "PAL_RESULT" in joined or "PAL_RESULT" in source,
        "mentions_primary": "PAL_PRIMARY" in joined or "PAL_PRIMARY" in source,
        "mentions_answer": "answer" in joined or "answer" in source,
    }


def main():
    try:
        payload = json.loads(sys.stdin.read())
    except Exception as error:
        print(json.dumps({"ok": False, "error": "invalid preflight input: %s" % error}))
        return
    program = payload.get("program", "")
    verifier = payload.get("verifier", "")
    result = {"ok": True}
    for key, source in (("program", program), ("verifier", verifier)):
        inspected = inspect(source)
        if not inspected.get("ok"):
            result[key] = inspected
            result["ok"] = False
            continue
        result[key] = inspected
    print(json.dumps(result))


if __name__ == "__main__":
    main()
