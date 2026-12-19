#!/usr/bin/env python3
"""テストの定義数と比率を集計する（#6139、#6950）。

実行数は Oracle の各 job の JUnit で確認する。ここでは引数の展開や skip を考慮しない。
Oracle の対象以外で意図的に境界を検査する Python テストだけ、関数・メソッドの
docstring の独立した行に「integration: component」か「integration: http」を書く。
実行対象の選択には使わない。複数の異なる指定があるときは分類を変えない。

使い方: scripts/test-pyramid.py [--github] [<repo の直下>]
目標から 10 ポイントを超えて外れたら警告する。比率だけでは検査を失敗にしない。
"""

from __future__ import annotations

import ast
import html
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

# 直接実行と importlib 経由のテストで同じ集計用モジュールを使う。
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import oracle_inventory

sys.path.pop(0)

TARGET = {"unit": 70, "integration": 20, "e2e": 10}
TOLERANCE = 10
INTEGRATIONS = ("free", "dedicated", "component", "http")
TS_TEST = re.compile(
    r"^\s*(?:it|test)(?:\.(?!describe|beforeEach|afterEach|beforeAll|afterAll|use|step|extend)\w+)*\(",
    re.M,
)


def layer_of(path: str, text: str) -> str | None:
    """ファイル単位の候補。Python は関数ごとに分類を確かめる。"""
    name = path.rsplit("/", 1)[-1]
    if re.search(r"\.spec\.tsx?$", name):
        return "e2e"
    if re.search(r"\.test\.(?:tsx?|mjs)$", name):
        return "unit"
    if name.endswith(".py") and (name.startswith("test_") or name.endswith("_test.py")):
        return "integration" if oracle_inventory.classify(path, text) != "unit" else "unit"
    return None


def definitions(path: str, text: str) -> Counter[str]:
    counts: Counter[str] = Counter()
    layer = layer_of(path, text)
    if layer is None:
        return counts
    if not path.endswith(".py"):
        counts[layer] = len(TS_TEST.findall(text))
        return counts

    tree = ast.parse(text, filename=path)
    groups = [tree.body, *(node.body for node in tree.body if isinstance(node, ast.ClassDef))]
    for group in groups:
        for test in group:
            if not isinstance(test, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            if not test.name.startswith("test_"):
                continue
            kind = "unit"
            if layer == "integration":
                kind = oracle_inventory.classify_function(path, text, test)
            if kind == "unit":
                lines = {line.strip() for line in (ast.get_docstring(test) or "").splitlines()}
                marks = [k for k in ("component", "http") if f"integration: {k}" in lines]
                if len(marks) == 1:
                    kind = marks[0]
            counts[kind] += 1
    return counts


def layers(row: Counter[str]) -> dict[str, int]:
    return {
        "unit": row["unit"],
        "integration": sum(row[k] for k in INTEGRATIONS),
        "e2e": row["e2e"],
    }


def ratio(row: dict[str, int]) -> str:
    n = sum(row.values()) or 1
    return " / ".join(f"{row[k] * 100 / n:.0f}%" for k in TARGET)


def report(counts: dict[str, Counter[str]], github: bool) -> None:
    total: Counter[str] = Counter()
    for row in counts.values():
        total.update(row)
    lines = [
        "テストの定義数（実行件数・合格件数ではありません）",
        "結合の内訳は Oracle Free 対象、専用環境、複数部品、HTTP の順。実績は各 job を参照。",
        "",
        "| 場所 | Unit | Integration | E2E | 比率（%） | Free | 専用 | 部品 | HTTP |",
        "| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |",
    ]
    for area, row in [*sorted(counts.items()), ("合計", total)]:
        values = layers(row)
        parts = " | ".join(str(row[k]) for k in INTEGRATIONS)
        name = html.escape(area).replace("|", "&#124;")
        lines.append(
            f"| {name} | {values['unit']} | {values['integration']} | {values['e2e']} "
            f"| {ratio(values)} | {parts} |"
        )
    goals = " / ".join(str(n) for n in TARGET.values())
    lines.extend(["", f"目標 {goals}（±{TOLERANCE} ポイント）"])
    output = "\n".join(lines)
    print(output)
    if github and (summary := os.getenv("GITHUB_STEP_SUMMARY")):
        with Path(summary).open("a", encoding="utf-8") as stream:
            print(f"\n### {output}\n", file=stream)
    totals = layers(total)
    for key, target in TARGET.items():
        actual = totals[key] * 100 / (sum(totals.values()) or 1)
        if abs(actual - target) > TOLERANCE:
            message = f"テストの比率: {key} は {actual:.0f}%（目標 {target}%、±{TOLERANCE}）"
            print(f"::warning::{message}" if github else f"注意: {message}")


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    root = Path(args[0]) if args else Path(__file__).resolve().parent.parent
    files = subprocess.run(
        ["git", "-C", str(root), "ls-files", "*.py", "*.ts", "*.tsx", "*.mjs"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    for path in files:
        full = root / path
        if full.is_file() and (
            row := definitions(path, full.read_text(encoding="utf-8", errors="replace"))
        ):
            counts[path.split("/", 1)[0]].update(row)
    report(counts, "--github" in sys.argv)
    return 0


if __name__ == "__main__":
    sys.exit(main())
