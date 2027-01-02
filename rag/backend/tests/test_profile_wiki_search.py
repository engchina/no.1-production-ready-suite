"""Wiki の参照範囲・順位融合・原文の引き継ぎを合成の索引で確認する。"""

from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from pr_backend_core.observability.tracing import SpanUpdate, observe_spans

from app.clients.oci_genai import OciGenAiClient
from app.clients.wiki_graph_store import WikiGraphStore
from app.clients.wiki_store import WikiStore
from app.config import Settings
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.rag.span_display import ANSWER_STEP_DISPLAY_NAMES
from app.rag.wiki_explorer import WikiExplorer
from app.schemas.knowledge_base import KnowledgeBaseRef
from app.schemas.search import RetrievedChunk
from app.schemas.wiki_graph import WikiSourceRef
from app.security.permissions import MENU_WIKI_SEARCH, ROUTE_PERMISSIONS
from tests.test_wiki_graph_api import PAGES, U


def kb(id: str) -> KnowledgeBaseRef:
    return KnowledgeBaseRef(id=id, name=id)


async def test_profile_access_and_manual_search_ignore_automatic_switches() -> None:
    cfg = SearchAnswerProfileConfig(knowledge_base_ids=["a", "b", "c"])
    profile = SimpleNamespace(
        status="ACTIVE",
        config=cfg,
        knowledge_bases=[
            SimpleNamespace(id=id, name=id, status=status)
            for id, status in [("a", "ACTIVE"), ("b", "ACTIVE"), ("c", "ARCHIVED")]
        ],
    )
    oracle: Any = SimpleNamespace(get_search_answer_profile=AsyncMock(return_value=profile))
    token = set_audit_request_context(
        AuditRequestContext(
            allowed_search_answer_profile_ids=frozenset({"p"}),
            allowed_knowledge_base_ids=frozenset({"a", "c"}),
        )
    )
    try:
        scope = await WikiExplorer.for_profile(oracle, "p")
        assert scope.ids == "a" and not scope.settings.rag_wiki_search_enabled
        for profile_id, kb_id in [("p", "b"), ("p", "c"), ("other", None)]:
            with pytest.raises(HTTPException) as exc:
                await WikiExplorer.for_profile(oracle, profile_id, kb_id)
            assert exc.value.status_code == 404
    finally:
        reset_audit_request_context(token)
    assert ROUTE_PERMISSIONS["POST", "/wiki-search/profiles/{scope_id}/search"] == {
        MENU_WIKI_SEARCH
    }


async def test_search_fuses_both_channels_with_scoped_memberships(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = [PAGES["a1"], PAGES["b1"]]
    items = [
        {
            "id": p.unit.unit_id,
            "label": p.unit.title,
            "document_id": p.unit.document_id,
            "document_name": p.unit.document_id,
            "chunk_set_id": p.unit.chunk_set_id,
            "source_hash": p.unit.source_hash,
        }
        for p in reversed(pages)
    ]
    keyword = AsyncMock(return_value={"items": items, "total": 2})
    vector = AsyncMock(return_value=pages)
    embed = AsyncMock(return_value=[[0.5]])
    resolve = AsyncMock(
        return_value=SimpleNamespace(
            sources=[1],
            catalog=[{"document_id": p.unit.document_id, "title": p.unit.title} for p in pages],
        )
    )
    summaries = AsyncMock(
        return_value={
            U["a1"]: {"excerpt": "合成の抜粋 a1。", "relation_count": 3},
            U["b1"]: {"excerpt": "合成の抜粋 b1。", "relation_count": 1},
        }
    )
    for obj, name, mock in [
        (WikiGraphStore, "search", keyword),
        (WikiGraphStore, "hit_summaries", summaries),
        (WikiStore, "resolve", resolve),
        (WikiStore, "pages", vector),
        (OciGenAiClient, "embed", embed),
    ]:
        monkeypatch.setattr(obj, name, mock)
    oracle: Any = SimpleNamespace(
        knowledge_base_ids_by_retrieved_document=AsyncMock(
            return_value={"doc-a": {"a"}, "doc-b": {"b"}}
        )
    )
    explorer = WikiExplorer(oracle, [kb("a"), kb("b")], Settings(rag_rrf_method_ratio=(7, 3)))
    stages: list[str] = []

    def listen(update: SpanUpdate) -> None:
        if update.display is not None and update.finished_at is not None:
            stages.append(str((update.display.params or {})["name"]))

    with observe_spans(listen):
        result = await explorer.search("質問", 0, 5)
    # 処理の経過に出す段（回答の工程と同じ span。名前は名前の表にある。#6247）。
    assert stages == [
        "Wiki: キーワードの検索",
        "Wiki: 目録の読み込み",
        "Wiki: 質問のベクトル化",
        "Wiki: 案内の候補の検索",
        "検索結果の統合（RRF）",
        "Wiki: 要約と関係の読み込み",
    ]
    assert set(stages) <= set(ANSWER_STEP_DISPLAY_NAMES)
    assert [u.id for u in result.items] == [U["a1"], U["b1"]]
    # 図は一覧のページに関係なく、当たった単位の全部を同じ順で使う（#7177）。
    assert result.hit_ids == [U["a1"], U["b1"]] and result.candidate_limit is None
    assert [u.knowledge_base_ids[0] for u in result.items] == ["a", "b"]
    by_id = {u.id: u for u in result.items}
    assert by_id[U["a1"]].excerpt == "合成の抜粋 a1。"
    assert by_id[U["a1"]].relation_count == 3
    assert by_id[U["b1"]].excerpt == "合成の抜粋 b1。"
    assert by_id[U["b1"]].relation_count == 1
    summaries.assert_awaited_once_with("a,b", [u.id for u in result.items])
    embed.assert_awaited_once_with(["質問"], input_type="SEARCH_QUERY")
    resolve.assert_awaited_once_with({"knowledge_base_id": "a,b"})
    assert keyword.await_count == 1
    second = await explorer.search("質問", 1, 1)
    assert [u.id for u in second.items] == [U["b1"]] and second.hit_ids == result.hit_ids
    # 候補の上限で切れたら、その件数を返す（総数を全部と見せない）。
    depth = explorer.settings.rag_retrieval_query_limit
    keyword.return_value = {"items": items, "total": depth + 1}
    assert (await explorer.search("質問", 0, 5)).candidate_limit == depth
    keyword.return_value = {"items": items, "total": 2}
    vector.return_value = pages * depth
    assert (await explorer.search("質問", 0, 5)).candidate_limit == depth
    # ファイルで絞ると、そのファイルだけを探し直す。候補には選んでいないファイルも残す（D-7187）。
    # 絞ると、選ぶ前の当たりに無かった doc-a の単位も見つかる。件数は選ぶ前の 1 件のまま。
    more = "f" * 64
    in_a = {"items": [items[1], {**items[1], "id": more, "source_hash": more}], "total": 2}
    keyword.side_effect = [in_a, {"items": items, "total": 2}]
    vector.side_effect = [pages[:1], pages]
    embed.reset_mock()
    narrowed = await explorer.search("質問", 0, 5, documents=["doc-a"])
    assert narrowed.hit_ids == [U["a1"], more] and narrowed.total == 2
    assert {(f.id, f.count) for f in narrowed.files} == {("doc-a", 1), ("doc-b", 1)}
    assert [c.kwargs["filters"].get("include_document_ids") for c in keyword.await_args_list][
        -2:
    ] == ['["doc-a"]', None]
    embed.assert_awaited_once()
    # レシピだけが違う同じ原文は 1 件にまとめ、両方の順位を 1 件に付ける（#7857）。
    twin = pages[0].model_copy(
        update={
            "unit": pages[0].unit.model_copy(
                update={"unit_id": "e" * 64, "chunk_set_id": "set-another-recipe"}
            )
        }
    )
    keyword.side_effect, vector.side_effect = None, None
    keyword.return_value = {"items": items, "total": 2}
    vector.return_value = [twin, *pages]
    merged = await explorer.search("質問", 0, 5)
    assert merged.hit_ids == [U["a1"], U["b1"]] and merged.total == 2
    assert {u.id: u.vector_rank for u in merged.items} == {U["a1"]: 1, U["b1"]: 2}
    keyword.return_value = {"items": [], "total": 0}
    assert (await explorer.search("質問", 0, 5)).total == 2


async def test_reading_originals_checks_hash_bytes_and_access(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = PAGES["a1"]
    ref = WikiSourceRef(unit_id=page.unit.unit_id, source_hash=page.unit.source_hash)
    chunk = RetrievedChunk(
        document_id=page.unit.document_id,
        file_name="合成 A.md",
        chunk_id=page.unit.source_chunk_ids[0],
        text=page.unit.text,
        score=1,
        metadata={},
    )
    rows = AsyncMock(return_value={ref.unit_id: {"page": page, "document_name": "合成 A.md"}})
    originals = AsyncMock(return_value=[chunk])
    monkeypatch.setattr(WikiGraphStore, "pages_by_unit", rows)
    monkeypatch.setattr(WikiStore, "read_sources", originals)
    scope = WikiExplorer(cast(Any, object()), [kb("a")], Settings())
    first = await scope.original(ref.unit_id)
    assert first.chunks[0].text == page.unit.text and first.context != page.unit.text
    assert await scope.selected([ref], {"knowledge_base_id": "a,b"}) == [chunk]
    originals.assert_awaited_with([page], {"knowledge_base_id": "a"})
    for stale, filters, source_chunks in [
        (ref.model_copy(update={"source_hash": "f" * 64}), {}, [chunk]),
        (ref, {"knowledge_base_id": "b"}, [chunk]),
        (ref, {}, []),
    ]:
        originals.return_value = source_chunks
        with pytest.raises(HTTPException) as exc:
            await scope.selected([stale], filters)
        assert exc.value.status_code == 409
    rows.return_value = {}
    with pytest.raises(HTTPException):
        await scope.selected([ref], {})
