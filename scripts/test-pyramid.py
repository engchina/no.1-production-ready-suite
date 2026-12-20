#!/usr/bin/env python3
"""テストの定義数と比率を集計する（#6139、#6950）。

実行数は Oracle の各 job の JUnit で確認する。ここでは引数の展開や skip を考慮しない。
Oracle の対象以外で意図的に境界を検査する Python テストだけ、関数・メソッドの
docstring の独立した行に「integration: component」か「integration: http」を書く。
実行対象の選択には使わない。複数の異なる指定があるときは分類を変えない。

使い方: scripts/test-pyramid.py [--github] [--base SHA] [<repo の直下>]
目標から 10 ポイントを超えて外れたら警告する。比率だけでは検査を失敗にしない。
"""

from __future__ import annotations

import argparse
import ast
import html
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

# 直接実行と importlib 経由のテストで同じ集計用モジュールを使う。
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import browser_inventory, component_inventory, oracle_inventory

sys.path.pop(0)

TARGET = {"unit": 70, "integration": 20, "e2e": 10}
TOLERANCE = 10
INTEGRATIONS = ("free", "dedicated", "component", "http")
BROWSERS = ("browser_real", "browser_mock", "browser_unknown")


def ts_counts(files: list[tuple[str, str]]) -> list[int]:
    if not files:
        return []
    result = subprocess.run(
        ["node", str(Path(__file__).with_name("test-definitions.mjs"))],
        input=json.dumps(files),
        text=True,
        check=True,
        stdout=subprocess.PIPE,
    )
    values: list[int] = json.loads(result.stdout)
    return values


def layer_of(path: str, text: str) -> str | None:
    """ファイル単位の候補。Python は関数ごとに分類を確かめる。"""
    name = path.rsplit("/", 1)[-1]
    if browser_inventory.classify(path, text):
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
        key = browser_inventory.classify(path, text) or layer
        counts[key] = 1 if path.endswith(".browser.mjs") else ts_counts([(path, text)])[0]
        return counts

    tree = ast.parse(text, filename=path)
    groups = [
        ("", tree.body),
        *((node.name + ".", node.body) for node in tree.body if isinstance(node, ast.ClassDef)),
    ]
    for prefix, group in groups:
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
                elif not marks and component_inventory.is_component(path, prefix + test.name):
                    kind = "component"
            counts[kind] += 1
    return counts


def layers(row: Counter[str]) -> dict[str, int]:
    return {
        "unit": row["unit"],
        "integration": sum(row[k] for k in INTEGRATIONS),
        "e2e": row["e2e"] + sum(row[k] for k in BROWSERS),
    }


def ratio(row: dict[str, int]) -> str:
    n = sum(row.values()) or 1
    return " / ".join(f"{row[k] * 100 / n:.2f}%" for k in TARGET)


def report(
    counts: dict[str, Counter[str]], github: bool, previous: dict[str, Counter[str]] | None = None
) -> None:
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
    lines.extend(
        [
            "",
            "| E2E の内訳 | 実 API（シナリオ群） | 模擬 API | 未確認 |",
            "| --- | ---: | ---: | ---: |",
        ]
    )
    for area, row in [*sorted(counts.items()), ("合計", total)]:
        if layers(row)["e2e"]:
            label = html.escape(area).replace("|", "&#124;")
            lines.append(f"| {label} | " + " | ".join(str(row[k]) for k in BROWSERS) + " |")
    if previous is not None:
        lines.extend(
            [
                "",
                "基準からの増減（両方に現在の分類を適用）",
                "",
                "| 場所 | Unit | Integration | E2E |",
                "| --- | ---: | ---: | ---: |",
            ]
        )
        old_total: Counter[str] = Counter()
        for old in previous.values():
            old_total.update(old)
        for area in [*sorted(counts.keys() | previous.keys()), "合計"]:
            before = layers(old_total if area == "合計" else previous.get(area, Counter()))
            after = layers(total if area == "合計" else counts.get(area, Counter()))
            delta = " | ".join(f"{after[key] - before[key]:+d}" for key in TARGET)
            label = html.escape(area).replace("|", "&#124;")
            lines.append(f"| {label} | {delta} |")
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


def inventory(root: Path, revision: str | None = None) -> dict[str, Counter[str]]:
    """過去のツリーではテスト定義だけを読み、当時のスクリプトは実行しない。"""

    def git(*args: str, data: bytes | None = None) -> bytes:
        return subprocess.run(
            ["git", "-C", str(root), *args], input=data, check=True, stdout=subprocess.PIPE
        ).stdout

    counts: dict[str, Counter[str]] = defaultdict(Counter)
    frontend: list[tuple[str, str]] = []

    def collect(path: str, text: str) -> None:
        if path.endswith((".py", ".browser.mjs")):
            counts[path.split("/", 1)[0]].update(definitions(path, text))
        else:
            frontend.append((path, text))

    paths: list[str] = []
    objects: list[bytes] = []
    if revision:
        ref = (
            git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}")
            .decode()
            .strip()
        )
        for entry in git("ls-tree", "-rz", ref).split(b"\0"):
            if not entry:
                continue
            meta, name = entry.split(b"\t", 1)
            if meta.startswith(b"100") and candidate(os.fsdecode(name)):
                objects.append(meta.split()[2])
                paths.append(os.fsdecode(name))
        blobs = git("cat-file", "--batch", data=b"".join(obj + b"\n" for obj in objects))
        start = 0
        for path in paths:
            header = blobs.index(b"\n", start)
            size = int(blobs[start:header].split()[2])
            end = header + 1 + size
            collect(path, blobs[header + 1 : end].decode(errors="replace"))
            start = end + 1
    else:
        for raw in git("ls-files", "-z").split(b"\0"):
            path = os.fsdecode(raw)
            full = root / path
            if not candidate(path) or full.is_symlink() or not full.is_file():
                continue
            collect(path, full.read_text(encoding="utf-8", errors="replace"))
    for (path, text), n in zip(frontend, ts_counts(frontend), strict=True):
        key = browser_inventory.classify(path, text) or "unit"
        counts[path.split("/", 1)[0]][key] += n
    return counts


def candidate(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    return name.endswith(
        (".spec.ts", ".spec.tsx", ".browser.mjs", ".test.ts", ".test.tsx", ".test.mjs", "_test.py")
    ) or (name.startswith("test_") and name.endswith(".py"))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path, nargs="?", default=Path(__file__).resolve().parents[1])
    parser.add_argument("--github", action="store_true")
    parser.add_argument("--base")
    args = parser.parse_args()
    base = args.base if args.base and args.base.strip("0") else None
    report(inventory(args.root), args.github, inventory(args.root, base) if base else None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
