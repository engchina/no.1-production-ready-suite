"""RAG の backend が返して画面に出る文・MCP の指示の和欧の空き（#6323）。

規則の正本は platform/docs/ux-contracts/messaging.md §4。判定は
`pr_backend_core.copy_rules`（画面の辞書の検査と同じ）。MCP のツールの説明は、この製品の契約
（platform/contracts/mcp/rag-tools.json）で確かめる。
"""

from __future__ import annotations

import json
from pathlib import Path

from pr_backend_core.copy_rules import (
    call_string_literals,
    find_missing_script_spaces,
    json_string_entries,
    mapping_entries,
)

from app.mcp.tools import INSTRUCTIONS
from app.rag.oracle_schema import oracle_schema_migration_sections
from app.rag.span_display import ANSWER_STAGE_LABELS
from app.security.permissions import PERMISSION_CATALOG

APP = Path(__file__).resolve().parents[1] / "app"


def test_http_error_details_put_spaces_between_scripts() -> None:
    entries = call_string_literals(APP.rglob("*.py"))
    assert len(entries) > 50
    assert find_missing_script_spaces(entries) == []


def test_screen_catalogs_put_spaces_between_scripts() -> None:
    """権限の一覧（ロールの画面）・回答の工程の名前・データを消す migration の説明。"""

    entries = [
        *[(f"permission:{item.code}:label", item.label) for item in PERMISSION_CATALOG],
        *[(f"permission:{item.code}:description", item.description) for item in PERMISSION_CATALOG],
        *mapping_entries(ANSWER_STAGE_LABELS, "stage:"),
        *[
            (f"migration:{section.name}", section.destructive_note)
            for section in oracle_schema_migration_sections()
            if section.destructive_note
        ],
    ]
    assert find_missing_script_spaces(entries) == []


def test_mcp_instructions_put_spaces_between_scripts() -> None:
    assert find_missing_script_spaces([("INSTRUCTIONS", INSTRUCTIONS)]) == []


def test_mcp_tool_definitions_put_spaces_between_scripts() -> None:
    """MCP のツールの説明（外部の Agent と組み込みの Runtime のモデルが読み、画面にも出る）。

    契約を書き直す PR はこの製品の job を動かすので、この製品の契約だけをここで確かめる。
    """

    contract = Path(__file__).resolve().parents[3] / "platform/contracts/mcp/rag-tools.json"
    entries = json_string_entries(
        json.loads(contract.read_text(encoding="utf-8")), frozenset({"description", "title"})
    )
    assert len(entries) > 20
    assert find_missing_script_spaces(entries) == []
