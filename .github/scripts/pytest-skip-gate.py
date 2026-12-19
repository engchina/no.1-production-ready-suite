#!/usr/bin/env python3
"""実 Oracle の結合テストの skip の監視（#1595）。

実 Oracle のテストは DB に届かない・準備が足りないと skip
する。CI でそのまま成功にすると、DB の準備が
壊れても「全部 skip で成功」になり、テストが壊れたまま気づかれない（#1595
で RAG の 13 件が壊れていた）。
pytest の JUnit XML（`--junitxml`）を読み、次のときに失敗する:
  - 実行したテストが 0 件、失敗またはエラーがある。
  - 許可の一覧（--allow。test の `<classname>::<name>`
  のモジュール名とテスト名、指定時は理由も完全一致）に無いテストが skip された。
`xfail` の事例（JUnit XML では `type="pytest.xfail"` の skipped）
は、実行して期待どおりに失敗したものなので
skip に数えない（既知の不具合を `xfail(strict=True,
raises=AssertionError)` で残す結合テスト。#5116）。

使い方: pytest-skip-gate.py <junit.xml> [--allow <文字列>]...
標準ライブラリだけを使う（runner の python3 で動く）。
"""

from __future__ import annotations

import argparse
import os
import sys
import xml.etree.ElementTree as ET  # nosec B405 - 自分の CI の pytest が書いた XML だけを読む
from pathlib import Path


def matches(rule: str, test_id: str, reason: str) -> bool:
    name, separator, required = rule.partition("=")
    return name == test_id and bool(reason) and (not separator or reason == required)


def safe_line(text: str) -> str:
    """JUnit 由来の値で CI のコマンドや Markdown の行を追加させない。"""
    return " ".join(text.split()).replace("`", "ʼ").replace("|", "｜")[:300]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("junit_xml")
    parser.add_argument("--allow", action="append", default=[], help="モジュール::テスト名[=理由]")
    parser.add_argument("--http", action="store_true", help="製品間の MCP HTTP 検査")
    args = parser.parse_args(argv)
    if args.http and args.allow:
        parser.error("HTTP の検査では skip を許可しません。")

    try:
        root = ET.parse(args.junit_xml).getroot()  # nosec B314 - 同上
    except (OSError, ET.ParseError):
        print("::error::pytest の結果を読み取れません。テストの開始と終了を確認してください。")
        return 1
    cases = list(root.iter("testcase"))
    unexpected: list[str] = []
    allowed: list[str] = []
    xfailed = failed = passed = 0
    for case in cases:
        if case.find("failure") is not None or case.find("error") is not None:
            failed += 1
            continue
        skipped = case.find("skipped")
        if skipped is None:
            passed += 1
            continue
        if skipped.get("type") == "pytest.xfail":
            xfailed += 1
            continue
        module = case.get("classname", "")
        test_id = f"{module}::{case.get('name', '')}"
        reason = (skipped.get("message") or skipped.text or "").strip()
        line = safe_line(f"{test_id}（{reason or '理由なし'}）")
        if any(matches(rule, test_id.removeprefix("tests."), reason) for rule in args.allow):
            allowed.append(line)
        else:
            unexpected.append(line)

    executed = passed + failed + xfailed
    counts = (
        len(cases),
        executed,
        passed,
        failed,
        xfailed,
        len(allowed),
        len(unexpected),
    )
    labels = (
        "報告件数",
        "実行",
        "成功",
        "失敗・エラー",
        "xfail",
        "許可済み skip",
        "未許可 skip",
    )
    print("、".join(f"{k} {v} 件" for k, v in zip(labels, counts, strict=True)))
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary).open("a", encoding="utf-8") as output:
            print(
                "### MCP HTTP の実績"
                if args.http
                else "### Oracle Free ジョブの実績（パラメーター展開後、分割単位）",
                file=output,
            )
            print("\n| " + " | ".join(labels) + " |", file=output)
            print("|" + "---:|" * len(labels), file=output)
            print("| " + " | ".join(map(str, counts)) + " |\n", file=output)
            for label, lines in (("許可済み", allowed), ("未許可", unexpected)):
                for detail in lines:
                    print(f"- {label} skip `{detail}`", file=output)
    for line in allowed:
        print(f"  許可した skip: {line}")
    if not executed:
        print("::error::実行したテストが 0 件です（対象のファイル・opt-in の環境変数を確かめる）。")
    if unexpected:
        for line in unexpected:
            print(f"::error::許可していない skip: {line.replace('%', '%25')}")
        print(
            "各製品の起動・認証とテストの前提を確認してください。"
            if args.http
            else "実 Oracle の接続・schema・権限と opt-in の環境変数を確認してください。"
        )
    return int(not executed or failed > 0 or bool(unexpected))


if __name__ == "__main__":
    sys.exit(main())
