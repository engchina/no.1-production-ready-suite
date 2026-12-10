"""backend の文の和欧の空きの検査（#6323）と、MCP のツールの定義の文。

規則の正本は platform/docs/ux-contracts/messaging.md §4。判定は
`@production-ready/ui` の copy-rules と同じ。
"""

from __future__ import annotations

import json
from pathlib import Path

from pr_backend_core.copy_rules import (
    NO_SPACE_BETWEEN_SCRIPTS,
    find_missing_script_spaces,
    json_string_entries,
    keyword_string_literals,
    mapping_entries,
)

PLATFORM = Path(__file__).resolve().parents[3]
CONTRACTS = sorted((PLATFORM / "contracts/mcp").glob("*-tools.json"))
PACKAGES = PLATFORM / "packages"


def test_detects_missing_spaces_between_scripts() -> None:
    for text in ("登録済みQ&Aの一覧", "最大3件です", "SQL生成評価", "nullです"):
        assert NO_SPACE_BETWEEN_SCRIPTS.search(text), text
    for text in (
        "登録済み Q&A の一覧",
        "最大 3 件です",
        "1〜10 で",
        "API エラー (502)",
        "{count} 件",
    ):
        assert not NO_SPACE_BETWEEN_SCRIPTS.search(text), text


def test_quotations_and_placeholders_are_not_checked() -> None:
    # 「」の中は利用者の文書・画面の名前の写し。f-string の差し込みは `{}` にして隣の字と分ける。
    entries = mapping_entries(
        {"quote": "本文の参照の表記（例: 「第3章」「別紙1」）。", "bad": "表示件数（上位N件）"}
    )
    assert find_missing_script_spaces(entries) == ["bad = 表示件数（上位N件）"]


def test_keyword_string_literals_reads_constants_and_fstrings(tmp_path: Path) -> None:
    source = tmp_path / "routes.py"
    source.write_text(
        "raise HTTPException(status_code=409, detail='このIDは使えません。')\n"
        "raise HTTPException(\n"
        "    status_code=404, detail=f'{name}が見つかりません。' if x else '見つかりません。'\n"
        ")\n"
        "Field(description='対象外のID')\n",
        encoding="utf-8",
    )
    entries = keyword_string_literals([source], {"detail"})
    assert [value for _, value in entries] == [
        "このIDは使えません。",
        "{}が見つかりません。",
        "見つかりません。",
    ]
    assert find_missing_script_spaces(entries) == [f"{source}:1 = このIDは使えません。"]


def test_mcp_tool_definitions_put_spaces_between_scripts() -> None:
    """MCP のツールの説明（外部の Agent と組み込みの Runtime のモデルが読み、画面にも出る）。"""

    assert {path.name for path in CONTRACTS} >= {
        "rag-tools.json",
        "nl2sql-tools.json",
        "agent-tools.json",
    }
    entries = [
        (f"{path.name}{name}", value)
        for path in CONTRACTS
        for name, value in json_string_entries(
            json.loads(path.read_text(encoding="utf-8")), frozenset({"description", "title"})
        )
    ]
    assert len(entries) > 500
    assert find_missing_script_spaces(entries) == []


def test_platform_http_error_details_put_spaces_between_scripts() -> None:
    """共通の API（認証・ユーザー管理・システム設定）が `HTTPException(detail=...)` で返す文。"""

    entries = keyword_string_literals(PACKAGES.glob("*/src/**/*.py"), {"detail"})
    assert len(entries) > 20
    assert find_missing_script_spaces(entries) == []
