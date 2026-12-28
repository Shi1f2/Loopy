"""Plans the changes used to find tests that can't fail. Only reads code, never runs it.

Usage: python testcheck.py <project> <out>, with the list of files as JSON on <out>/files.json.
Writes <out>/plan.json, one changed file per planned change, and <out>/broken/ with every
function in the project broken.
"""
import ast
import copy
import json
import os
import re
import sys

ROOT, OUT = sys.argv[1], sys.argv[2]
BROKEN = "broken by Loopy"


def is_pytest_file(name):
    return name.startswith("test_") or name.endswith("_test.py")


def is_check_script(name):
    return bool(re.search(r"(^|_)(checks?|verify|tests?)(_|\.py$)", name))


def dotted(node):
    return node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", "")


def expects_error(node):
    """with pytest.raises(...): a failure inside it is what the test wants."""
    return isinstance(node, (ast.With, ast.AsyncWith)) and any(
        isinstance(i.context_expr, ast.Call) and re.search("raises|warns", dotted(i.context_expr.func), re.I)
        for i in node.items)


def is_self_assert(node):
    return (isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Attribute) and node.value.func.attr.startswith("assert")
            and dotted(node.value.func.value) == "self" and not re.search("raises|warns|logs", node.value.func.attr, re.I))


def find_checks(node):
    for child in ast.iter_child_nodes(node):
        if isinstance(child, ast.Assert) or is_self_assert(child):
            yield child
        elif not expects_error(child):
            yield from find_checks(child)


IMPOSSIBLE = ast.parse("object()", mode="eval").body  # Equal to nothing except itself.


def swap_equal(compare):
    if not (isinstance(compare, ast.Compare) and isinstance(compare.ops[-1], (ast.Eq, ast.Is))):
        return False
    if len(compare.ops) == 1 and isinstance(compare.left, ast.Constant):
        compare.left = copy.deepcopy(IMPOSSIBLE)
    else:
        compare.comparators[-1] = copy.deepcopy(IMPOSSIBLE)
    return True


def impossible_answer(node):
    """One version per ==, each with an answer nothing can be equal to."""
    if isinstance(node, ast.Assert):
        is_and = isinstance(node.test, ast.BoolOp) and isinstance(node.test.op, ast.And)
        for i in range(len(node.test.values) if is_and else 1):
            new = copy.deepcopy(node)
            if swap_equal(new.test.values[i] if is_and else new.test):
                yield [new]
    elif node.value.func.attr in ("assertEqual", "assertEquals", "assertIs", "assertListEqual", "assertDictEqual") and len(node.value.args) >= 2:
        new = copy.deepcopy(node)
        new.value.args[0 if isinstance(node.value.args[0], ast.Constant) else 1] = copy.deepcopy(IMPOSSIBLE)
        yield [new]


def always_wrong(node):
    """Does everything the check does, then fails."""
    if isinstance(node, ast.Assert):
        return [ast.Assert(ast.Subscript(ast.Tuple([node.test, ast.Constant(False)], ast.Load()), ast.Constant(1), ast.Load()))]
    return [node, ast.Assert(ast.Constant(False))]


def marks_arrival(_):
    return ast.parse("__import__('os')._exit(97)").body


def changed(tree, target, new):
    """The file with one check swapped. The tree is put back afterwards."""
    for parent in ast.walk(tree):
        for _, body in ast.iter_fields(parent):
            if isinstance(body, list) and any(item is target for item in body):
                i = next(i for i, item in enumerate(body) if item is target)
                body[i:i + 1] = new
                try:
                    return ast.unparse(ast.fix_missing_locations(tree))
                finally:
                    body[i:i + len(new)] = [target]
    raise ValueError("check not found")


FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)


def find_tests(tree):
    for node in tree.body:
        if isinstance(node, FUNCTION) and node.name.startswith("test"):
            yield node.name, node
        elif isinstance(node, ast.ClassDef) and (node.name.startswith("Test") or any(dotted(b).endswith("TestCase") for b in node.bases)):
            for item in node.body:
                if isinstance(item, FUNCTION) and item.name.startswith("test"):
                    yield f"{node.name}::{item.name}", item


def break_functions(tree):
    count = 0
    for node in ast.walk(tree):
        if isinstance(node, FUNCTION):
            node.body = ast.parse(f"raise RuntimeError({BROKEN!r})").body
            count += 1
    return count


def write(name, text):
    path = os.path.join(OUT, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return name


def main():
    with open(os.path.join(OUT, "files.json"), encoding="utf-8") as f:
        files = json.load(f)
    tests, broken, number = [], [], 0
    for file in files:
        name = os.path.basename(file)
        try:
            with open(os.path.join(ROOT, file), encoding="utf-8-sig") as f:
                source = f.read()
            tree = ast.parse(source)
        except (SyntaxError, ValueError):
            continue
        if is_pytest_file(name):
            found = [(test_id, node) for test_id, node in find_tests(tree)]
        elif name != "conftest.py" and is_check_script(name) and any(isinstance(n, ast.Assert) for n in ast.walk(tree)):
            found = [(None, tree)]
        else:
            if name != "conftest.py" and break_functions(tree):
                broken.append(write("broken/" + file, ast.unparse(tree)))
            continue
        for test_id, node in found:
            checks = []
            for check in find_checks(node):
                versions = {"impossible": list(impossible_answer(check)), "wrong": [always_wrong(check)], "arrival": [marks_arrival(check)]}
                saved = {}
                for kind, news in versions.items():
                    saved[kind] = []
                    for new in news:
                        number += 1
                        saved[kind].append(write(f"changes/{number}.py", changed(tree, check, new)))
                checks.append({"line": check.lineno, "text": ast.get_source_segment(source, check), **saved})
            tests.append({"file": file, "id": test_id, "line": getattr(node, "lineno", 1), "checks": checks})
    write("plan.json", json.dumps({"tests": tests, "broken": [b.removeprefix("broken/") for b in broken]}))


main()
