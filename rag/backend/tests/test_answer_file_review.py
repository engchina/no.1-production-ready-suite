"""資料を選んで質問を送り直すときの検索の範囲と、選べる資料の数の上限（#5981・#6053）。

決定 D-7177（docs/decisions/D-7177-wiki-graph-first.md）を確かめる。
"""

import json

import pytest
from fastapi import HTTPException

from app.api.routes import search
from app.clients import oracle as oracle_client
from app.config import Settings
from app.mcp.tools import ChatInput, FileSelection, SearchInput, _chat_request, _search_request
from app.rag import file_review
from app.schemas.search import SearchRequest


def test_file_review_limit_setting_has_a_default_and_a_range() -> None:
    """上限は RAG の設定 RAG_FILE_REVIEW_MAX_FILES（既定 50、1〜50。#5981・D-7187）。"""
    from pr_backend_core.config import settings_env_names
    from pydantic import ValidationError

    assert settings_env_names(Settings)["rag_file_review_max_files"] == "RAG_FILE_REVIEW_MAX_FILES"
    assert Settings().rag_file_review_max_files == 50
    for value in (0, 51):
        with pytest.raises(ValidationError):
            Settings(rag_file_review_max_files=value)


@pytest.mark.anyio
async def test_mcp_internal_tool_returns_the_configured_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Agent の同じ面は、MCP の内部のツールで RAG の設定の上限を読む（#5981）。"""
    from app.mcp import tools as mcp_tools

    monkeypatch.setattr(mcp_tools, "get_settings", lambda: Settings(rag_file_review_max_files=7))
    output = await mcp_tools.file_review_limits(mcp_tools.FileReviewLimitsInput())
    assert output.selection_limit == 7
    tool = mcp_tools.build_rag_mcp_server(None).tools["rag_file_review_limits"]  # type: ignore[arg-type]
    assert tool.listed is False and tool.read_only


@pytest.mark.anyio
async def test_list_messages_statement_keeps_order_by_after_normalization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """実行される文（改行を消した後）で ORDER BY と bind が行コメントに入らない（#5923）。"""
    statements: list[str] = []

    async def fetch_all(statement: str, binds: object = None) -> list[dict[str, object]]:
        statements.append(oracle_client._normalize_sql(statement))
        return []

    client = oracle_client.OracleClient()
    monkeypatch.setattr(client, "_fetch_all", fetch_all)
    assert await client.list_messages("conversation-a", limit=5) == []
    (statement,) = statements
    assert "--" not in statement
    assert statement.index(":conversation_id") < statement.index("ORDER BY m.created_at ASC")
    assert statement.endswith("FETCH NEXT :limit ROWS ONLY")
    # 送り直した質問の検索の範囲の印も読む（#6053）。
    assert "m.file_scope_json" in statement


def test_both_mcp_tools_share_retrieval_constraints() -> None:
    selection = FileSelection(
        include=["doc-a"], exclude=["doc-b"], required=["doc-d"], candidates_only=True
    )
    for request in (
        _chat_request(ChatInput(query="質問", file_selection=selection)),
        _search_request(SearchInput(query="質問", file_selection=selection)),
    ):
        assert not request.generate_answer
        assert request.required_document_ids == ["doc-d"]
        assert json.loads(request.filters["include_document_ids"]) == ["doc-a"]
        assert json.loads(request.filters["exclude_document_ids"]) == ["doc-b"]
    filters = file_review.scoped_filters({"include_document_ids": '["doc-c"]'}, ["doc-a"], [])
    assert json.loads(filters["include_document_ids"]) == []


@pytest.mark.anyio
async def test_search_screen_checks_the_selection_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    """RAG 検索の画面の検索し直しも、選んだ資料の数を確かめる（#5981・#6053）。"""
    monkeypatch.setattr(file_review, "get_settings", lambda: Settings(rag_file_review_max_files=2))
    monkeypatch.setattr(search, "get_settings", lambda: Settings(rag_file_review_max_files=2))
    assert (await search.get_file_scope_limits()).data == {"selection_limit": 2}

    def request(include: list[str], required: list[str]) -> SearchRequest:
        filters = {"include_document_ids": json.dumps(include)} if include else {}
        return SearchRequest(query="合成の質問", filters=filters, required_document_ids=required)

    # 上限ちょうどと、範囲の無い通常の検索は通る。
    for accepted in (request(["a", "b"], []), request([], ["a", "b"]), request([], [])):
        search._ensure_file_scope_within_limit(accepted)
    for rejected in (request(["a", "b", "c"], []), request([], ["a", "b", "c"])):
        with pytest.raises(HTTPException) as error:
            search._ensure_file_scope_within_limit(rejected)
        assert error.value.status_code == 422
        assert error.value.detail == "一度に選べる資料は 2 件までです。"
