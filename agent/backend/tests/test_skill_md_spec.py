"""組み込みのスキル（repo 直下の `skills/`）は Agent Skills の仕様と外部へ配る形を満たす（#1816）。

- 仕様の検証は公式の `skills-ref`（anthropics/agentskills の参照実装）の `validate`。
- 仕様・best practices の目安（本文 500 行以内、参照は本文から 1 段の深さ）と、本プロダクトの拡張
  （`metadata` の MCP ツールの宣言が RAG / NL2SQL の MCP の契約にあるツールか）を確かめる。
- Control Plane のツールを宣言するスキル（`control-plane:<ツール>`。#5837）は、MCP の契約の代わりに
  `tool_registry` のツールの定義（引数・結果の schema）と照らす。
- AIDP の Agent の接続のツールを宣言するスキル（`aidp:send_message`。#5932）は、A2A のツールの定義
  （`a2a.A2A_TOOL_*`）と照らす。AIDP を配備した構成にだけ登録する。
- Claude Code の plugin marketplace（`.claude-plugin/marketplace.json` と
  `skills/.claude-plugin/plugin.json`）の必須の項目と、plugin の置き場所。
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
import skills_ref  # type: ignore[import-untyped]  # 型の情報（py.typed）が無い
import yaml
from pr_system_settings.chat_attachments.tools import CHAT_ATTACHMENT_TOOL_SPECS

from app.features.agent.a2a import A2A_TOOL_INPUT_SCHEMA, A2A_TOOL_NAME, A2A_TOOL_OUTPUT_SCHEMA
from app.features.agent.builtin_runtime import CONTROL_PLANE_SERVER_ID
from app.features.agent.config import AIDP_CONNECTION_ID
from app.features.agent.skills import (
    AIDP_BUILTIN_SKILL_IDS,
    BUILTIN_SKILL_IDS,
    BUILTIN_SKILLS_DIR,
    skill_registry,
)
from app.features.agent.skills_loader import (
    METADATA_FINAL_ANSWER_TOOLS,
    METADATA_MCP_TOOLS,
    load_skills_from_dir,
)
from app.features.agent.tools import tool_registry

REPO_ROOT = BUILTIN_SKILLS_DIR.parent
CONTRACTS = REPO_ROOT / "platform/contracts/mcp"
SKILL_DIRS = sorted(
    path for path in BUILTIN_SKILLS_DIR.iterdir() if path.is_dir() and not path.name.startswith(".")
)
SKILL_NAMES = [path.name for path in SKILL_DIRS]
# Agent の中にだけあるツールの出所（MCP サーバーでは提供しない。外部の Agent では使えない）。
AGENT_ONLY_SERVERS = frozenset({CONTROL_PLANE_SERVER_ID, AIDP_CONNECTION_ID})
# SKILL.md から読んだ定義（構成によって登録しないスキルも含む。登録の有無は別のテスト）。
SKILLS = {
    skill.id: skill for skill in load_skills_from_dir(str(BUILTIN_SKILLS_DIR), source="builtin")
}


def _frontmatter(skill_dir: Path) -> tuple[dict[str, object], str]:
    text = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
    _, raw, body = text.split("---", 2)
    data = yaml.safe_load(raw)
    assert isinstance(data, dict)
    return data, body


def _tool_contracts(server: str) -> list[dict[str, object]]:
    """接続のツールの定義（名前・引数と結果の schema）。

    MCP 接続（`rag` / `nl2sql`）は公開の契約、`control-plane` は `tool_registry` のツールの定義、
    `aidp` は A2A のツールの定義。
    """
    if server == AIDP_CONNECTION_ID:
        return [
            {
                "name": A2A_TOOL_NAME,
                "inputSchema": A2A_TOOL_INPUT_SCHEMA,
                "outputSchema": A2A_TOOL_OUTPUT_SCHEMA,
            }
        ]
    if server == CONTROL_PLANE_SERVER_ID:
        definitions: list[dict[str, object]] = [
            {
                "name": definition.name,
                "inputSchema": definition.input_schema,
                "outputSchema": definition.output_schema,
            }
            for definition in tool_registry.definitions()
        ]
        # 会話の添付を読むツール（添付があるときに Runtime が渡す。#7265）。結果の項目は説明にある。
        definitions.extend(
            {"name": spec.name, "description": spec.description, "inputSchema": spec.input_schema}
            for spec in CHAT_ATTACHMENT_TOOL_SPECS
        )
        return definitions
    contract = json.loads((CONTRACTS / f"{server}-tools.json").read_text(encoding="utf-8"))
    tools: list[dict[str, object]] = contract["tools"]
    return tools


def _contract_tools(server: str) -> set[str]:
    return {str(tool["name"]) for tool in _tool_contracts(server)}


def test_builtin_skills_are_the_skill_folders() -> None:
    assert set(SKILL_NAMES) == set(BUILTIN_SKILL_IDS) | set(AIDP_BUILTIN_SKILL_IDS)
    assert set(SKILLS) == set(SKILL_NAMES)
    for name in BUILTIN_SKILL_IDS:
        skill = skill_registry.get(name)
        assert skill is not None and skill.source == "builtin"
    # AIDP のスキルは、AIDP を配備していない構成（テストの既定）では登録しない（#5932）。
    for name in AIDP_BUILTIN_SKILL_IDS:
        assert skill_registry.get(name) is None


@pytest.mark.parametrize("skill_dir", SKILL_DIRS, ids=SKILL_NAMES)
def test_skill_folder_passes_the_reference_validator(skill_dir: Path) -> None:
    assert skills_ref.validate(skill_dir) == []


@pytest.mark.parametrize("skill_dir", SKILL_DIRS, ids=SKILL_NAMES)
def test_skill_md_follows_best_practices(skill_dir: Path) -> None:
    data, body = _frontmatter(skill_dir)
    description = str(data["description"])
    # 外部の Agent が選べるよう、何をするか＋いつ使うか（「使う」）と MCP サーバーを書く。
    assert "使う" in description
    if _declared_servers(skill_dir) <= AGENT_ONLY_SERVERS:
        # Agent の中のツールだけを使うスキルは、業務 Agent 専用（外部の Agent では使えない）と書く。
        assert "業務 Agent" in description
        assert "外部の Agent" in str(data["compatibility"])
    else:
        assert "MCP サーバー" in description
    # 本文は 500 行以内。長い参照は references/ に出し、本文から 1 段の深さで参照する。
    assert len(body.strip().splitlines()) <= 500
    linked = set(re.findall(r"\]\((references/[^)]+)\)", body))
    files = (
        {
            path.relative_to(skill_dir).as_posix()
            for path in (skill_dir / "references").rglob("*")
            if path.is_file()
        }
        if (skill_dir / "references").is_dir()
        else set()
    )
    assert linked == files
    for reference in files:
        assert "](references/" not in (skill_dir / reference).read_text(encoding="utf-8")


@pytest.mark.parametrize("skill_dir", SKILL_DIRS, ids=SKILL_NAMES)
def test_skill_mcp_tools_exist_in_the_mcp_contracts(skill_dir: Path) -> None:
    data, body = _frontmatter(skill_dir)
    metadata = data["metadata"]
    assert isinstance(metadata, dict)
    declared = str(metadata[METADATA_MCP_TOOLS]).split()
    for token in declared:
        server, _, tool = token.partition(":")
        assert server in {"rag", "nl2sql", CONTROL_PLANE_SERVER_ID, AIDP_CONNECTION_ID}
        assert tool in _contract_tools(server), token
        # 本文は MCP サーバー名と、宣言したツールの素の名前で書く（ツールの一覧の節は置かない。
        # 一覧は metadata とモデルに渡すツールの定義にある）。Control Plane のツールに接続は無い。
        # AIDP の Agent は MCP サーバーではないので、接続の名前で書く。
        if server == AIDP_CONNECTION_ID:
            assert f"接続 `{server}`" in body
        elif server != CONTROL_PLANE_SERVER_ID:
            assert f"MCP サーバー `{server}`" in body
        assert f"`{tool}`" in body
    skill = SKILLS[skill_dir.name]
    assert sorted(
        f"{item.server_id}:{tool}" for item in skill.mcp_requirements for tool in item.tool_names
    ) == sorted(declared)


@pytest.mark.parametrize("skill_dir", SKILL_DIRS, ids=SKILL_NAMES)
def test_final_answer_tools_are_declared_mcp_tools(skill_dir: Path) -> None:
    """回答をそのまま返すツール（#5342）は、宣言した MCP のツールで、RAG の回答のツールだけ。"""
    data, _ = _frontmatter(skill_dir)
    metadata = data["metadata"]
    assert isinstance(metadata, dict)
    declared = set(str(metadata[METADATA_MCP_TOOLS]).split())
    finals = set(str(metadata.get(METADATA_FINAL_ANSWER_TOOLS) or "").split())
    assert finals <= declared
    assert finals <= {"rag:rag_search", "rag:rag_chat"}
    skill = SKILLS[skill_dir.name]
    assert {f"{item.server_id}:{item.tool_name}" for item in skill.final_answer_tools} == finals


# 組み込み Runtime だけがツールの結果に足すフィールド（外部の Agent には返らない）。スキルの本文では
# 「組み込みの Agent」の行にだけ書く（読み手を分ける。docs/agents/prompts.md）。
RUNTIME_ONLY_FIELDS = frozenset({"next_step", "rag_calls_remaining"})
BUILTIN_AGENT_MARK = "組み込みの Agent"
_CODE_SPAN = re.compile(r"`([^`]+)`")
# 識別子とみなす `code`（日本語の例・「mcp__rag__」のような前置きの例は対象外）。
_IDENTIFIER = re.compile(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*")
_LITERALS = frozenset({"true", "false", "null"})


_DESCRIBED_VALUE = re.compile(r"(?<![A-Za-z0-9_])[a-z][a-z0-9_]*(?![A-Za-z0-9_])")


def _schema_vocabulary(node: object, found: set[str]) -> None:
    """JSON schema の中のフィールド名・enum / const の文字列の値・説明に書いた値の名前を集める。

    説明の値は、文字列のフィールドの値の一覧
    （`role` の「retrieved_anchor / entity_expansion」など）。
    """
    if isinstance(node, dict):
        description = node.get("description")
        if isinstance(description, str):
            found.update(_DESCRIBED_VALUE.findall(description))
        for key in ("properties", "$defs"):
            children = node.get(key)
            if isinstance(children, dict):
                if key == "properties":
                    found.update(str(name) for name in children)
                for child in children.values():
                    _schema_vocabulary(child, found)
        for key in ("enum", "const"):
            values = node.get(key)
            for value in values if isinstance(values, list) else [values]:
                if isinstance(value, str):
                    found.add(value)
        for key, value in node.items():
            if key not in ("properties", "$defs", "enum", "const"):
                _schema_vocabulary(value, found)
    elif isinstance(node, list):
        for item in node:
            _schema_vocabulary(item, found)


def _contract_vocabulary(server: str) -> set[str]:
    tools = _tool_contracts(server)
    found = {str(tool["name"]) for tool in tools}
    for tool in tools:
        _schema_vocabulary(tool.get("inputSchema"), found)
        _schema_vocabulary(tool.get("outputSchema"), found)
    return found


def _identifiers(text: str) -> list[str]:
    """`code` の識別子（`format: "compact"`・`wait_seconds=40` は引数の名前）。"""
    names: list[str] = []
    for raw in _CODE_SPAN.findall(text):
        name = re.split(r"[:=]", raw, maxsplit=1)[0].strip()
        if _IDENTIFIER.fullmatch(name) and "__" not in name:
            names.append(name)
    return names


def _declared_servers(skill_dir: Path) -> set[str]:
    data, _ = _frontmatter(skill_dir)
    metadata = data["metadata"]
    assert isinstance(metadata, dict)
    return {token.partition(":")[0] for token in str(metadata[METADATA_MCP_TOOLS]).split()}


@pytest.mark.parametrize("skill_dir", SKILL_DIRS, ids=SKILL_NAMES)
def test_skill_body_fields_exist_in_the_mcp_contracts(skill_dir: Path) -> None:
    """本文が書くツール・引数・結果のフィールドと値は、宣言した MCP サーバーの契約にある。

    外部の Agent にも配るので、MCP が実際に返すものだけを書く。組み込み Runtime だけが足す
    フィールドは `RUNTIME_ONLY_FIELDS` に限り、「組み込みの Agent」の行にだけ書く。MCP サーバーも
    使う（外部の Agent でも使える）スキルでは、Agent の中にだけあるツールの名前も同じ（#7266）。
    Control Plane のツールを宣言するスキルは、そのツールの定義（引数・結果の schema）のものだけ。
    """
    _, body = _frontmatter(skill_dir)
    servers = _declared_servers(skill_dir)
    vocabulary = set().union(*(_contract_vocabulary(server) for server in servers))
    allowed = vocabulary | servers | _LITERALS | RUNTIME_ONLY_FIELDS
    unknown = sorted(
        {name for name in _identifiers(body) for part in name.split(".") if part not in allowed}
    )
    assert unknown == [], unknown
    agent_only = set().union(*(_contract_tools(server) for server in AGENT_ONLY_SERVERS))
    marked = RUNTIME_ONLY_FIELDS | (agent_only if servers - AGENT_ONLY_SERVERS else set())
    for line in body.splitlines():
        runtime_only = marked & {part for name in _identifiers(line) for part in name.split(".")}
        assert not runtime_only or BUILTIN_AGENT_MARK in line, line


@pytest.mark.parametrize("skill_dir", SKILL_DIRS, ids=SKILL_NAMES)
def test_skill_body_calls_only_declared_tools(skill_dir: Path) -> None:
    """本文で呼ぶ MCP のツールは frontmatter の `production-ready-mcp-tools` で宣言したもの。"""
    data, body = _frontmatter(skill_dir)
    metadata = data["metadata"]
    assert isinstance(metadata, dict)
    declared = {token.partition(":")[2] for token in str(metadata[METADATA_MCP_TOOLS]).split()}
    all_tools = _contract_tools("rag") | _contract_tools("nl2sql")
    called = {name for name in _identifiers(body) if name in all_tools}
    assert called <= declared, sorted(called - declared)


def test_claude_code_plugin_marketplace_lists_the_skills_folder() -> None:
    marketplace = json.loads(
        (REPO_ROOT / ".claude-plugin/marketplace.json").read_text(encoding="utf-8")
    )
    assert marketplace["name"] and marketplace["owner"]["name"]
    [entry] = marketplace["plugins"]
    assert entry["source"] == "./skills"
    plugin_root = REPO_ROOT / entry["source"]
    manifest = json.loads((plugin_root / ".claude-plugin/plugin.json").read_text(encoding="utf-8"))
    # entry の名前（install の ID）と plugin.json の名前（スキルの前置き）をそろえる。
    assert manifest["name"] == entry["name"]
    # plugin の root（skills/）の直下の <name>/SKILL.md をスキルとして読ませる。
    assert manifest["skills"] == "./"
