"""NL2SQL の backend が返して画面に出る文・MCP の指示の和欧の空き（#6323）。

規則の正本は platform/docs/ux-contracts/messaging.md §4。判定は
`pr_backend_core.copy_rules`（画面の辞書の検査と同じ）。MCP のツールの説明は、この製品の契約
（platform/contracts/mcp/nl2sql-tools.json）で確かめる。
"""

from __future__ import annotations

import json
from pathlib import Path

from pr_backend_core.copy_rules import (
    call_string_literals,
    find_missing_script_spaces,
    json_string_entries,
)

from app.features.mcp.tools import _INSTRUCTIONS
from app.features.nl2sql.service import _QUESTION_SLOT_LABELS
from app.security.permissions import PERMISSION_CATALOG

APP = Path(__file__).resolve().parents[1] / "app"


def test_http_error_details_put_spaces_between_scripts() -> None:
    entries = call_string_literals(APP.rglob("*.py"))
    assert len(entries) > 50
    assert find_missing_script_spaces(entries) == []


def test_screen_catalogs_put_spaces_between_scripts() -> None:
    """権限の一覧（ロールの画面）と、質問のテンプレートの欄名（画面のテンプレートと同じ語）。

    欄名の照合は空白を除いて行うので、空白の無い入力も同じ欄になる
    （`test_nl2sql_service_text_scanning.py`）。
    """

    entries = [
        *[(f"permission:{item.code}:label", item.label) for item in PERMISSION_CATALOG],
        *[(f"permission:{item.code}:description", item.description) for item in PERMISSION_CATALOG],
        *[(f"question_slot:{label}", label) for label in _QUESTION_SLOT_LABELS],
    ]
    assert find_missing_script_spaces(entries) == []


def test_mcp_instructions_put_spaces_between_scripts() -> None:
    assert find_missing_script_spaces([("instructions", _INSTRUCTIONS)]) == []


def test_mcp_tool_definitions_put_spaces_between_scripts() -> None:
    """MCP のツールの説明（外部の Agent と組み込みの Runtime のモデルが読み、画面にも出る）。

    契約を書き直す PR はこの製品の job を動かすので、この製品の契約だけをここで確かめる。
    """

    contract = Path(__file__).resolve().parents[3] / "platform/contracts/mcp/nl2sql-tools.json"
    entries = json_string_entries(
        json.loads(contract.read_text(encoding="utf-8")), frozenset({"description", "title"})
    )
    assert len(entries) > 20
    assert find_missing_script_spaces(entries) == []
