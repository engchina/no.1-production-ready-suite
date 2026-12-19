"""実 Oracle のテストを、import や DB 接続をせずに検査・列挙する。"""

from __future__ import annotations

import argparse
import ast
import re
from functools import lru_cache
from pathlib import Path

PRODUCTS = ("rag", "nl2sql", "agent")
ROOT = Path(__file__).resolve().parents[1]
# Free 用のスイッチだけでは専用環境が必要なファイルを区別できない。
DEDICATED = {
    "nl2sql/backend/tests/test_nl2sql_cross_schema_integration.py",  # Select AI
    "nl2sql/backend/tests/test_select_ai_quoted_object_list_oracle_live.py",
    "nl2sql/backend/tests/test_nl2sql_name_order_oracle_live.py",  # 既存のカタログが必要
}
# 専用テストが同居する場合は、CI の skip 許可リストの対象だけを認める。
MIXED = {
    "nl2sql/backend/tests/test_nl2sql_synthetic_oracle_live.py": (
        "test_capture_session_reads_adb_load_operations"
    ),
    "nl2sql/backend/tests/test_nl2sql_synthetic_preview_oracle_live.py": (
        "test_select_ai_generates_into_staging_only"
    ),
}
FREE_FLAGS = {
    "NL2SQL_RUN_ORACLE_INTEGRATION",
    "AGENT_RUN_ORACLE_INTEGRATION",
    "NL2SQL_SYNTHETIC_LIVE_TEST",
}
DEDICATED_FLAGS = {
    "NL2SQL_RUN_DEEPSEC_INTEGRATION",
    "NL2SQL_SYNTHETIC_LLM_LIVE_TEST",
    "NL2SQL_SYNTHETIC_ADB_LIVE_TEST",
}
# fixture の判定そのものを検査し、接続をすべて置き換える 2 件。
MOCK_FIXTURES = {
    "test_oracle_db_fixture_skips_with_reason_when_schema_was_not_updated",
    "test_oracle_db_fixture_fails_instead_of_skip_when_oracle_is_required",
}
# rag/backend/tests/conftest.py で oracle_schema_locked は oracle_db に依存する。
DB_FIXTURES = {"oracle_db", "oracle_schema_locked"}
Function = ast.FunctionDef | ast.AsyncFunctionDef


def _signals(node: ast.AST) -> set[str]:
    """fixture と、環境変数を読む式だけを調べる。コメントや説明文は対象外。"""
    signals: set[str] = set()
    for item in ast.walk(node):
        value = None
        if isinstance(item, ast.Call):
            name = getattr(item.func, "attr", getattr(item.func, "id", ""))
            if name in {"usefixtures", "getfixturevalue"}:
                signals.update(
                    arg.value
                    for arg in item.args
                    if isinstance(arg, ast.Constant) and isinstance(arg.value, str)
                )
            if item.args and (
                name == "getenv"
                or (
                    name == "get"
                    and isinstance(item.func, ast.Attribute)
                    and ast.unparse(item.func.value) in {"os.environ", "environ"}
                )
            ):
                value = item.args[0]
        elif isinstance(item, ast.Subscript) and ast.unparse(item.value) in {
            "os.environ",
            "environ",
        }:
            value = item.slice
        if (
            isinstance(value, ast.Constant)
            and isinstance(value.value, str)
            and value.value.endswith(("_INTEGRATION", "_LIVE_TEST"))
        ):
            signals.add(value.value)
    return signals


def _fixture_options(fn: Function) -> tuple[str, bool]:
    for dec in fn.decorator_list:
        if (
            isinstance(dec, ast.Call)
            and getattr(dec.func, "attr", getattr(dec.func, "id", "")) == "fixture"
        ):
            options = {
                k.arg: k.value.value for k in dec.keywords if isinstance(k.value, ast.Constant)
            }
            name = options.get("name")
            return (
                name if isinstance(name, str) else fn.name,
                options.get("autouse") is True,
            )
    return fn.name, False


@lru_cache(maxsize=16)
def _inventory(path: str, text: str) -> tuple[str, dict[int, str]]:
    if path in DEDICATED:
        return "dedicated", {}
    # 大半のファイルには opt-in も fixture もない。必要な場合だけ AST を作る。
    candidate = re.search(r"(?:oracle_live|oracle_integration|_oracle)\.py$", path)
    if not candidate and not any(
        k in text for k in (*DB_FIXTURES, "_oracle_test_db", "_INTEGRATION", "_LIVE_TEST")
    ):
        return "unit", {}
    tree = ast.parse(text, filename=path)
    functions = [n for n in ast.walk(tree) if isinstance(n, Function)]
    db_names = DB_FIXTURES.copy()
    helper = False
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                if alias.name.split(".")[-1] == "_oracle_test_db" or (
                    isinstance(node, ast.ImportFrom)
                    and (node.module or "").endswith("._oracle_test_db")
                ):
                    helper = True
    if helper:
        db_names.add("_schema_connection")
        for imp in ast.walk(tree):
            if isinstance(imp, ast.ImportFrom) and (imp.module or "").endswith("._oracle_test_db"):
                db_names.update(
                    a.asname or a.name for a in imp.names if a.name == "_schema_connection"
                )
    flags = _signals(tree)
    unknown = (
        {f for f in flags if f.endswith(("_INTEGRATION", "_LIVE_TEST"))}
        - FREE_FLAGS
        - DEDICATED_FLAGS
    )
    if unknown:
        raise ValueError(f"{path}: 未分類の実 DB 用スイッチ {sorted(unknown)}")
    module = _signals(
        ast.Module(
            body=[n for n in tree.body if not isinstance(n, (Function, ast.ClassDef))],
            type_ignores=[],
        )
    )
    # fixture が別の fixture に依存する場合や接続用の補助関数を通す場合もたどる。
    refs: dict[int, set[str]] = {}
    for f in functions:
        names = module | _signals(f) | {a.arg for a in f.args.args + f.args.kwonlyargs}
        names.update(
            n.func.id
            for n in ast.walk(f)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
        )
        if helper:
            names.update(n.attr for n in ast.walk(f) if isinstance(n, ast.Attribute))
            names.update(n.id for n in ast.walk(f) if isinstance(n, ast.Name))
        if path == "rag/backend/tests/test_oracle_test_db_guard.py" and f.name in MOCK_FIXTURES:
            names.discard("oracle_db")
        refs[f.lineno] = names
    for cls in (c for c in ast.walk(tree) if isinstance(c, ast.ClassDef)):
        marks = _signals(
            ast.Module(
                body=[n for n in cls.body if not isinstance(n, (Function, ast.ClassDef))],
                type_ignores=[],
            )
        )
        for dec in cls.decorator_list:
            marks |= _signals(dec)
        for method in cls.body:
            if isinstance(method, Function):
                refs[method.lineno].update(marks)
    kinds: dict[int, str] = {}

    def visit_scope(body: list[ast.stmt], inherited: dict[str, Function], auto: set[str]) -> None:
        # fixture の登録名は関数名と異なる場合がある。クラス内の定義や自動適用は外に漏らさない。
        visible = inherited.copy()
        automatic = auto.copy()
        for fn in body:
            if isinstance(fn, Function):
                name, autouse = _fixture_options(fn)
                visible[name] = fn
                if autouse:
                    automatic.add(name)

        def dependencies_of(signals: set[str]) -> set[str]:
            dependencies = signals.copy()
            while True:
                more = {name for name, fn in visible.items() if refs[fn.lineno] & dependencies}
                if more <= dependencies:
                    return dependencies
                dependencies |= more

        free = dependencies_of(FREE_FLAGS | db_names)
        dedicated = dependencies_of(DEDICATED_FLAGS)
        for item in body:
            if isinstance(item, ast.ClassDef):
                visit_scope(item.body, visible, automatic)
            elif isinstance(item, Function) and item.name.startswith("test_"):
                used = refs[item.lineno] | automatic
                kinds[item.lineno] = (
                    "dedicated" if used & dedicated else "free" if used & free else "unit"
                )

    visit_scope(tree.body, {}, set())
    if "free" in kinds.values() or (
        not functions and (helper or flags & (FREE_FLAGS | DB_FIXTURES))
    ):
        if any(kinds.get(f.lineno) == "dedicated" and f.name != MIXED.get(path) for f in functions):
            raise ValueError(f"{path}: Free と専用環境のテストの混在を確認してください")
        return "free", kinds
    if flags & DEDICATED_FLAGS:
        return "dedicated", kinds
    if (
        candidate
        or flags & FREE_FLAGS
        or (
            helper
            and path
            not in {
                "rag/backend/tests/test_oracle_test_cleanup.py",
                "rag/backend/tests/test_oracle_test_db_guard.py",
            }
        )
    ):
        raise ValueError(f"{path}: 実 DB テストか確認してください")
    return "unit", kinds


def classify(path: str, text: str) -> str:
    return _inventory(path, text)[0]


def classify_function(path: str, text: str, function: Function) -> str:
    kind, kinds = _inventory(path, text)
    return kinds.get(function.lineno, kind)


def discover(product: str, root: Path = ROOT) -> list[str]:
    backend = root / product / "backend"
    files = []
    for file in sorted((backend / "tests").rglob("*.py")):
        if not (file.name.startswith("test_") or file.name.endswith("_test.py")):
            continue
        if classify(file.relative_to(root).as_posix(), file.read_text(encoding="utf-8")) == "free":
            files.append(file.relative_to(backend).as_posix())
    if not files:
        raise ValueError(f"{product}: Oracle Free のテストが 0 件です")
    return files


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("product", choices=PRODUCTS)
    print(*discover(parser.parse_args().product), sep="\n")
