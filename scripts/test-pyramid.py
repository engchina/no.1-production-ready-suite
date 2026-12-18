#!/usr/bin/env python3
"""テストの層ごとの数と比率を数える（#6139。目標は Unit 70% / Integration 20% / E2E 10%）。

層の決め方（静的に数える。parametrize の展開はしない）:
  - E2E:         Playwright の spec（*.spec.ts / *.spec.tsx）の test( … )。
  - Integration: backend の pytest のうち、実 Oracle を使うファイル（oracle-integration.yml
  が実行するものと同じ印を持つもの）の test 関数。
  - Unit:        それ以外の pytest の test 関数と、frontend の単体テスト（*.test.ts
  / *.test.tsx / *.test.mjs）の it( / test(。

使い方: scripts/test-pyramid.py [--github] [<repo の直下>]
  --github を付けると、目標から 10 ポイントを超えて外れた層を
  GitHub の warning（::warning::）で出す。
終了コードは常に 0（測定であって、merge を止める検査ではない）。
"""

from __future__ import annotations

import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

TARGET = {"unit": 70, "integration": 20, "e2e": 10}
TOLERANCE = 10
PY_TEST = re.compile(r"^\s*(?:async\s+)?def\s+test_", re.M)
TS_TEST = re.compile(
    r"^\s*(?:it|test)(?:\.(?!describe|beforeEach|afterEach|beforeAll|afterAll|use|step|extend)\w+)*\(",
    re.M,
)
# 実 Oracle のテストの印（.github/workflows/oracle-integration.yml が実行するものと同じ定義）:
# RAG は fixture `oracle_db` と tests/_oracle_test_db、NL2SQL /
# Agent は <製品>_RUN_ORACLE_INTEGRATION の skipif。
# 語の境界を付ける（設定の名前 oracle_db_test_timeout_seconds などに当てない）。
ORACLE = re.compile(r"\boracle_db\b|\b_oracle_test_db\b|_RUN_ORACLE_INTEGRATION\b")


def layer_of(path: str, text: str) -> str | None:
    name = path.rsplit("/", 1)[-1]
    if re.search(r"\.spec\.tsx?$", name):
        return "e2e"
    if re.search(r"\.test\.(?:tsx?|mjs)$", name):
        return "unit"
    if name.endswith(".py") and (name.startswith("test_") or name.endswith("_test.py")):
        return "integration" if ORACLE.search(text) else "unit"
    return None


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    github = "--github" in sys.argv[1:]
    root = Path(args[0]) if args else Path(__file__).resolve().parent.parent
    files = subprocess.run(
        ["git", "-C", str(root), "ls-files", "*.py", "*.ts", "*.tsx", "*.mjs"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    counts: dict[str, dict[str, int]] = defaultdict(lambda: {"unit": 0, "integration": 0, "e2e": 0})
    for path in files:
        full = root / path
        if not full.is_file():
            continue
        text = full.read_text(encoding="utf-8", errors="replace")
        layer = layer_of(path, text)
        if layer is None:
            continue
        pattern = PY_TEST if path.endswith(".py") else TS_TEST
        counts[path.split("/", 1)[0]][layer] += len(pattern.findall(text))

    total = {"unit": 0, "integration": 0, "e2e": 0}
    print(f"{'場所':<10} {'unit':>7} {'integ':>7} {'e2e':>7}   比率（unit / integration / e2e）")
    for area in sorted(counts):
        row = counts[area]
        for key in total:
            total[key] += row[key]
        print(f"{area:<10} {row['unit']:>7} {row['integration']:>7} {row['e2e']:>7}   {ratio(row)}")
    print(
        f"{'合計':<10} {total['unit']:>7} {total['integration']:>7} "
        f"{total['e2e']:>7}   {ratio(total)}"
    )
    print(
        f"目標       {TARGET['unit']} / {TARGET['integration']} / "
        f"{TARGET['e2e']}（±{TOLERANCE} ポイント）"
    )

    all_tests = sum(total.values()) or 1
    for key, target in TARGET.items():
        actual = total[key] * 100 / all_tests
        if abs(actual - target) > TOLERANCE:
            message = f"テストの比率: {key} は {actual:.0f}%（目標 {target}%、±{TOLERANCE}）"
            print(f"::warning::{message}" if github else f"注意: {message}")
    return 0


def ratio(row: dict[str, int]) -> str:
    n = sum(row.values()) or 1
    return " / ".join(f"{row[k] * 100 / n:.0f}%" for k in ("unit", "integration", "e2e"))


if __name__ == "__main__":
    sys.exit(main())
