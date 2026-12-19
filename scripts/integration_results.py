"""JUnit と Playwright の実行件数とブラウザー検査のジョブ数を単位別に報告する。"""

from __future__ import annotations

import argparse
import json
import os
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from xml.parsers import expat


@dataclass
class Counts:
    passed: int = 0
    failed: int = 0
    errors: int = 0
    xfailed: int = 0
    skipped: int = 0
    flaky: int = 0

    @property
    def executed(self) -> int:
        return self.passed + self.failed + self.errors + self.xfailed + self.flaky

    @property
    def ok(self) -> bool:
        # 許可する skip の照合とジョブ自体の成否は既存の検査で判定する。
        return self.executed > 0 and not (self.failed or self.errors)

    def row(self, name: str, unit: str) -> str:
        return (
            f"| {name} | {unit} | {self.executed + self.skipped} | {self.executed} |"
            f" {self.passed} | {self.failed} | {self.errors} |"
            f" {self.xfailed} | {self.skipped} | {self.flaky} |"
        )


def junit(path: Path) -> Counts:
    """本文を保持せず、pytest と Playwright の testcase を一度ずつ数える。"""
    counts = Counts()
    stack: list[str] = []
    outcomes: set[str] = set()

    def reject_doctype(*args: object) -> None:
        raise ValueError

    def start(tag: str, attrs: dict[str, str]) -> None:
        parent = stack[-1] if stack else ""
        if len(stack) >= 64 or (not stack and tag not in {"testsuite", "testsuites"}):
            raise ValueError
        if tag == "testcase":
            if parent != "testsuite" or "testcase" in stack:
                raise ValueError
            outcomes.clear()
        elif parent == "testcase":
            if tag == "skipped" and attrs.get("type") == "pytest.xfail":
                tag = "xfail"
            outcomes.add(tag)
        stack.append(tag)

    def end(tag: str) -> None:
        stack.pop()
        if tag == "testcase":
            if "error" in outcomes:
                counts.errors += 1
            elif "failure" in outcomes:
                counts.failed += 1
            elif "skipped" in outcomes:
                counts.skipped += 1
            elif "xfail" in outcomes:
                counts.xfailed += 1
            else:
                counts.passed += 1

    parser = expat.ParserCreate()
    parser.StartDoctypeDeclHandler = reject_doctype
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    with path.open("rb") as source:
        parser.ParseFile(source)
    return counts


def number(value: object) -> int:
    if type(value) is not int or not 0 <= value <= 2**31 - 1:
        raise ValueError
    return value


def playwright(path: Path) -> Counts:
    data = json.loads(path.read_bytes())
    if not isinstance(data, dict) or not isinstance(data.get("stats"), dict):
        raise TypeError
    stats = data["stats"]
    return Counts(
        passed=number(stats["expected"]),
        failed=number(stats["unexpected"]),
        skipped=number(stats["skipped"]),
        flaky=number(stats["flaky"]),
    )


def read_counts(raw: object) -> Counts:
    if not isinstance(raw, str) or len(raw) > 1024:
        raise ValueError
    data = json.loads(raw)
    if not isinstance(data, dict) or data.keys() != asdict(Counts()).keys():
        raise ValueError
    return Counts(**{key: number(value) for key, value in data.items()})


def summary(names: list[str]) -> int:
    if len(set(names)) != len(names) or not all(
        re.fullmatch(r"[a-zA-Z0-9_-]+", name) for name in names
    ):
        return 1
    try:
        jobs = json.loads(os.environ.get("TEST_RESULTS", ""))
    except (ValueError, RecursionError):
        return 1
    if not isinstance(jobs, dict):
        return 1
    print("### テスト実績\n")
    print("| 対象 | 単位 | 報告 | 実行 | 成功・期待通り | 失敗 | エラー | xfail | skip | flaky |")
    print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    ok = True
    for name in names:
        job = jobs.get(name)
        if not isinstance(job, dict):
            job = {}
        result = job.get("result")
        if result == "skipped":
            print(f"| {name} | 未実行 | — | — | — | — | — | — | — | — |")
            continue
        if result != "success":
            ok = False
        outputs = job.get("outputs")
        if not isinstance(outputs, dict):
            outputs = {}
        shards = 2 if name == "rag-oracle" or outputs.get("counts2") else 1
        unit = "ジョブ" if name.endswith("-browser-oracle") else "件"
        if name.endswith("-e2e"):
            unit = "件（模擬 API）"
        for index in range(1, shards + 1):
            label = f"{name} ({index}/{shards})" if shards > 1 else name
            if result != "success":
                label += "（ジョブ失敗・中断）"
            try:
                counts = read_counts(outputs.get("counts" if index == 1 else "counts2"))
                if unit == "ジョブ" and counts.executed + counts.skipped != 1:
                    raise ValueError
            except (ValueError, RecursionError):
                print(f"| {label} | 欠損・不正 | — | — | — | — | — | — | — | — |")
                ok = False
                continue
            print(counts.row(label, unit))
            ok = ok and counts.ok
    print("\n実行には xfail と flaky を含み、skip を除きます。ジョブはブラウザー検査一式です。")
    return int(not ok)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("junit", "playwright"):
        report = commands.add_parser(name)
        report.add_argument("source", type=Path)
        report.add_argument("output", type=Path)
    browser = commands.add_parser("browser")
    browser.add_argument("outcome", choices=("success", "failure", "cancelled", "skipped"))
    browser.add_argument("output", type=Path)
    aggregate = commands.add_parser("ci-summary")
    aggregate.add_argument("names", nargs="+")
    args = parser.parse_args(argv)
    if args.command == "ci-summary":
        return summary(args.names)
    if args.command != "browser":
        try:
            counts = junit(args.source) if args.command == "junit" else playwright(args.source)
        except (
            OSError,
            ValueError,
            TypeError,
            LookupError,
            RecursionError,
            expat.ExpatError,
        ):
            print("テストの結果がないか、形式が不正です。")
            return 1
    else:
        counts = Counts(
            passed=int(args.outcome == "success"),
            failed=int(args.outcome == "failure"),
            skipped=int(args.outcome in {"cancelled", "skipped"}),
        )
    args.output.write_text(json.dumps(asdict(counts), separators=(",", ":")), encoding="utf-8")
    print(counts.row("実績", "ジョブ" if args.command == "browser" else "件"))
    return int(not counts.ok)


if __name__ == "__main__":
    raise SystemExit(main())
