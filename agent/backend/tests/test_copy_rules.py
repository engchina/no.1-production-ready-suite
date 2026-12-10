"""Agent の backend が返して画面に出る文・MCP の指示・組み込みのスキルの和欧の空き（#6323）。

規則の正本は platform/docs/ux-contracts/messaging.md §4。判定は
`pr_backend_core.copy_rules`（画面の辞書の検査と同じ）。MCP のツールの説明は、この製品の契約
（platform/contracts/mcp/agent-tools.json）で確かめる。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import cast

from fastapi import Request
from pr_backend_core.copy_rules import (
    call_string_literals,
    find_missing_script_spaces,
    json_string_entries,
)

from app.features.agent.confirmation import APPROVED_FAQ_PROMPT
from app.features.agent.mcp_server import build_agent_mcp_server
from app.features.agent.runtime import AgentRuntimeRepository
from app.features.agent.skills import BUILTIN_SKILLS_DIR
from app.features.agent.skills_loader import load_skills_from_dir
from app.security.permissions import PERMISSION_CATALOG

APP = Path(__file__).resolve().parents[1] / "app"


def test_http_error_details_put_spaces_between_scripts() -> None:
    entries = call_string_literals(APP.rglob("*.py"))
    assert len(entries) > 20
    assert find_missing_script_spaces(entries) == []


def test_screen_catalogs_put_spaces_between_scripts() -> None:
    """権限の一覧・組み込みの業務 Agent とスキルの名前と説明・確認のカードの問い。"""

    agents = AgentRuntimeRepository().list_agents()
    skills = load_skills_from_dir(str(BUILTIN_SKILLS_DIR), source="builtin")
    assert agents and skills
    entries = [
        *[(f"permission:{item.code}:label", item.label) for item in PERMISSION_CATALOG],
        *[(f"permission:{item.code}:description", item.description) for item in PERMISSION_CATALOG],
        *[(f"agent:{agent.id}:name", agent.name) for agent in agents],
        *[(f"agent:{agent.id}:description", agent.description or "") for agent in agents],
        *[(f"skill:{skill.id}:name", skill.name) for skill in skills],
        *[(f"skill:{skill.id}:description", skill.description) for skill in skills],
        ("confirmation:approved_faq", APPROVED_FAQ_PROMPT),
    ]
    assert find_missing_script_spaces(entries) == []


def test_mcp_instructions_put_spaces_between_scripts() -> None:
    instructions = build_agent_mcp_server(cast(Request, None)).instructions or ""
    assert find_missing_script_spaces([("instructions", instructions)]) == []


def test_mcp_tool_definitions_put_spaces_between_scripts() -> None:
    """MCP のツールの説明（外部の Agent と組み込みの Runtime のモデルが読み、画面にも出る）。

    契約を書き直す PR はこの製品の job を動かすので、この製品の契約だけをここで確かめる。
    """

    contract = Path(__file__).resolve().parents[3] / "platform/contracts/mcp/agent-tools.json"
    entries = json_string_entries(
        json.loads(contract.read_text(encoding="utf-8")), frozenset({"description", "title"})
    )
    assert len(entries) > 20
    assert find_missing_script_spaces(entries) == []
