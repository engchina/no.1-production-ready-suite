"""回答の経路（#5332）。合成の質問と stub の依存で確かめる。

RAG 検索（画面の `/api/search`・`/stream`・検索だけ）と品質評価は、既定では基本の RAG（⑤⑥ 検索と
文脈の補完 → ⑧ 回答）で、登録済みQ&A・業務ガイドの照合（③）・⑦ 根拠の拡張をしない。画面の
「拡張あり」（#7456）をオンにしたときと、
業務ガイドの下書きの試答・MCP は ③・FAQ・⑦ を含む経路。⑤⑥ と ⑧ は両方の経路で同じ関数を通る。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from time import perf_counter
from typing import Any
from unittest.mock import AsyncMock

import pytest
import rag_engine.generation.answering as answering
from fastapi import HTTPException
from pytest import MonkeyPatch

from app.api.routes import search as search_route
from app.config import get_settings
from app.rag import evaluation as evaluation_module
from app.rag.answer_engine import AnswerEngine
from app.rag.pipeline import BASIC_FLOW, EXPANDED_FLOW, AnswerFlow
from app.rag.support_guide_runtime import GUIDE_LOAD_FAILED_KEY
from app.schemas.evaluation import EvaluationCase
from app.schemas.search import SearchRequest, SearchResponse
from tests.support import AsgiTestClient
from tests.test_answer_engine import SavingOracle, _doc_chunk, _run_with_progress
from tests.test_entry_order import _install

pytestmark = pytest.mark.usefixtures("system_access")

QUESTION = "合成の登録方法は？"


def _response() -> SearchResponse:
    return SearchResponse(answer="", citations=[], trace_id="trace-flow", elapsed_ms=1.0)


@pytest.mark.parametrize(
    ("body", "expected_flow"),
    [({}, BASIC_FLOW), ({"expanded": True}, EXPANDED_FLOW)],
    ids=["default", "expanded"],
)
def test_search_route_uses_the_flow_of_the_switch(
    monkeypatch: MonkeyPatch, body: dict[str, object], expected_flow: AnswerFlow
) -> None:
    from app.main import app

    captured: list[object] = []

    async def fake_run(request: SearchRequest, **options: Any) -> SearchResponse:
        captured.append(options.get("flow"))
        return _response()

    monkeypatch.setattr(search_route, "_run_search_with_timeout", fake_run)
    response = AsgiTestClient(app).post("/api/search", json={"query": QUESTION, **body})

    assert response.status_code == 200
    assert captured == [expected_flow]


@pytest.mark.parametrize(
    ("body", "expected_flow"),
    [({}, BASIC_FLOW), ({"expanded": True}, EXPANDED_FLOW)],
    ids=["default", "expanded"],
)
def test_search_stream_route_uses_the_flow_of_the_switch(
    monkeypatch: MonkeyPatch, body: dict[str, object], expected_flow: AnswerFlow
) -> None:
    from app.main import app

    captured: list[tuple[str, object]] = []

    async def fake_checked(request: SearchRequest, settings: Any, **options: Any) -> Any:
        captured.append(("resolve", options.get("flow")))
        return (request, settings, None, None), None

    async def fake_stream(_resolved: Any, **options: Any) -> AsyncIterator[str]:
        captured.append(("pipeline", options.get("flow")))
        yield "event: done\ndata: {}\n\n"

    monkeypatch.setattr(search_route, "_checked_query_context", fake_checked)
    monkeypatch.setattr(search_route, "_stream_search_events_with_timeout", fake_stream)
    response = AsgiTestClient(app).post("/api/search/stream", json={"query": QUESTION, **body})

    assert response.status_code == 200
    assert captured == [("resolve", expected_flow), ("pipeline", expected_flow)]


async def test_guide_preview_uses_the_expanded_flow(monkeypatch: MonkeyPatch) -> None:
    captured: list[object] = []

    async def fake_run(request: SearchRequest, **options: Any) -> SearchResponse:
        captured.append(options.get("flow"))
        return _response()

    monkeypatch.setattr(search_route, "_run_search_with_timeout", fake_run)
    await search_route.run_guide_preview(SearchRequest(query=QUESTION), object())  # type: ignore[arg-type]

    assert captured == [EXPANDED_FLOW]


async def test_search_with_timeout_passes_the_flow_to_the_entry_and_the_pipeline(
    monkeypatch: MonkeyPatch,
) -> None:
    """時間の上限つきの実行は、入口の解決と pipeline に同じ経路を渡す（MCP・後続の入口も同じ）。"""
    captured: list[tuple[str, object]] = []

    async def fake_checked(request: SearchRequest, settings: Any, **options: Any) -> Any:
        captured.append(("resolve", options.get("flow")))
        captured.append(("interactive", options.get("interactive")))
        return (request, settings, None, None), None

    class Pipeline:
        def __init__(self, **kwargs: Any) -> None:
            captured.append(("pipeline", kwargs.get("flow")))

        async def run(self, *_args: Any, **_kwargs: Any) -> SearchResponse:
            return _response()

    monkeypatch.setattr(search_route, "_checked_query_context", fake_checked)
    monkeypatch.setattr(search_route, "RagPipeline", Pipeline)
    for flow in (BASIC_FLOW, EXPANDED_FLOW):
        captured.clear()
        await search_route._run_search_with_timeout(
            SearchRequest(query=QUESTION), flow=flow, interactive=True
        )
        assert captured == [("resolve", flow), ("interactive", True), ("pipeline", flow)]


@pytest.mark.parametrize("path", ["/api/search", "/api/search/stream"])
def test_total_time_starts_before_the_guide_is_selected(
    monkeypatch: MonkeyPatch, path: str
) -> None:
    """合計の時間は、業務ガイドの選択を含む入口の処理の前から数える（#7671）。"""
    from app.main import app

    clock = [100.0]
    started: list[float | None] = []

    async def fake_checked(request: SearchRequest, settings: Any, **_options: Any) -> Any:
        clock[0] += 5.6
        return (request, settings, None, None), None

    class Pipeline:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        async def run(
            self, *_args: Any, started_at: float | None = None, **_kwargs: Any
        ) -> SearchResponse:
            started.append(started_at)
            return _response()

    monkeypatch.setattr(search_route, "perf_counter", lambda: clock[0])
    monkeypatch.setattr(search_route, "_checked_query_context", fake_checked)
    monkeypatch.setattr(search_route, "RagPipeline", Pipeline)
    response = AsgiTestClient(app).post(path, json={"query": QUESTION, "expanded": True})

    assert response.status_code == 200
    assert started == [100.0]


async def test_pipeline_counts_the_total_time_from_the_given_start(
    monkeypatch: MonkeyPatch,
) -> None:
    """応答の合計の時間は、渡した受付の時刻から数える（#7671）。"""
    response, _steps, _llm, _oracle = await _run_with_progress(
        monkeypatch, SearchRequest(query=QUESTION), started_at=perf_counter() - 60
    )
    assert response.elapsed_ms >= 60_000


@pytest.mark.parametrize(
    ("options", "expected_flow"),
    [({}, BASIC_FLOW), ({"flow": EXPANDED_FLOW}, EXPANDED_FLOW)],
    ids=["default", "expanded"],
)
async def test_evaluation_uses_one_flow_and_defaults_to_basic(
    monkeypatch: MonkeyPatch, options: Any, expected_flow: AnswerFlow
) -> None:
    """品質評価は既定で基本の RAG を使い、入口の解決と pipeline に同じ経路を渡す（#7456）。"""
    captured: list[tuple[str, object]] = []

    async def fake_resolve(request: SearchRequest, settings: Any, **options: Any) -> Any:
        captured.append(("resolve", options.get("flow")))
        return request, settings, None, None

    class Pipeline:
        def __init__(self, **kwargs: Any) -> None:
            captured.append(("pipeline", kwargs.get("flow")))

        async def run(self, *_args: Any, **_kwargs: Any) -> SearchResponse:
            return _response()

    async def no_same_text(_ids: Any) -> dict[str, list[str]]:
        return {}

    monkeypatch.setattr(search_route, "_resolve_query_context", fake_resolve)
    monkeypatch.setattr(evaluation_module, "RagPipeline", Pipeline)
    runner = evaluation_module.EvaluationRunner(same_text_documents=no_same_text)
    metrics = await runner.run(
        cases=[EvaluationCase(id="row-2", query=QUESTION)],
        search_answer_profile_id="bv-1",
        **options,
    )

    assert metrics.error_count == 0
    assert {flow for _, flow in captured} == {expected_flow}
    assert ("resolve", expected_flow) in captured
    assert ("pipeline", expected_flow) in captured


async def test_basic_flow_entry_does_not_match_business_guides(monkeypatch: MonkeyPatch) -> None:
    order: list[str] = []
    _install(monkeypatch, order)
    request = SearchRequest(query=QUESTION, search_answer_profile_id="bv-1")

    _, basic_settings, _, applied = await search_route._resolve_query_context(
        request, get_settings(), flow=BASIC_FLOW
    )
    assert applied == "bv-1"
    assert order == []
    assert not basic_settings.rag_support_guide

    await search_route._resolve_query_context(request, get_settings(), flow=EXPANDED_FLOW)
    assert order == [f"guide:{QUESTION}"]


async def test_basic_flow_entry_rejects_a_chosen_approved_faq(monkeypatch: MonkeyPatch) -> None:
    order: list[str] = []
    _install(monkeypatch, order)
    looked_up: list[str] = []

    async def fake_find(*_args: Any) -> Any:
        looked_up.append("faq")
        return None

    monkeypatch.setattr(search_route, "find_approved_faq", fake_find)
    request = SearchRequest(
        query=QUESTION, search_answer_profile_id="bv-1", approved_faq_id="faq-1"
    )

    with pytest.raises(HTTPException) as raised:
        await search_route._resolve_query_context(request, get_settings(), flow=BASIC_FLOW)

    assert raised.value.status_code == 422
    assert raised.value.detail == search_route.APPROVED_FAQ_BASIC_FLOW_MESSAGE
    assert looked_up == [] and order == []


def _spy(monkeypatch: MonkeyPatch, owner: Any, name: str, calls: list[str]) -> None:
    original: Callable[..., Any] = getattr(owner, name)

    def wrapper(*args: Any, **kwargs: Any) -> Any:
        calls.append(name if kwargs.get("rerank_phase", "main_search") == "main_search" else "")
        return original(*args, **kwargs)

    async def async_wrapper(self: Any, *args: Any, **kwargs: Any) -> Any:
        calls.append(name)
        return await original(self, *args, **kwargs)

    import inspect

    monkeypatch.setattr(
        owner, name, async_wrapper if inspect.iscoroutinefunction(original) else wrapper
    )


@pytest.mark.parametrize(
    ("flow", "expanded"),
    [(BASIC_FLOW, False), (EXPANDED_FLOW, True)],
    ids=["basic", "expanded"],
)
async def test_pipeline_calls_the_expansion_only_in_the_expanded_flow(
    monkeypatch: MonkeyPatch, flow: AnswerFlow, expanded: bool
) -> None:
    """⑤⑥（主の検索と文脈の補完）と ⑧（回答）は両方の経路で同じ関数、⑦ は拡張の経路だけ。"""
    calls: list[str] = []
    _spy(monkeypatch, answering, "build_adb_hybrid_answer_context", calls)
    _spy(monkeypatch, answering, "_expand_evidence", calls)
    _spy(monkeypatch, answering, "_answer_from_evidence", calls)
    _spy(monkeypatch, AnswerEngine, "_search_expansions", calls)

    response, steps, _llm, _oracle = await _run_with_progress(
        monkeypatch, SearchRequest(query=QUESTION), flow=flow
    )

    called = [name for name in calls if name]
    assert called.count("build_adb_hybrid_answer_context") == 1
    assert called.count("_answer_from_evidence") == 1
    assert ("_expand_evidence" in called) is expanded
    assert ("_search_expansions" in called) is expanded
    started = {stage for stage, outcome in steps if outcome == "started"}
    assert ("answer_step:章節の拡張" in started) is expanded
    assert response.answer


@pytest.mark.parametrize("flow", [BASIC_FLOW, EXPANDED_FLOW])
@pytest.mark.parametrize("wiki_enabled", [False, True])
@pytest.mark.parametrize("generate_answer", [False, True])
async def test_only_expanded_flow_with_wiki_enabled_starts_wiki(
    monkeypatch: MonkeyPatch, flow: AnswerFlow, wiki_enabled: bool, generate_answer: bool
) -> None:
    """同じプロファイルの有効設定でも、基本の検索は Wiki の取得を一度も始めない。"""
    monkeypatch.setenv("RAG_WIKI_SEARCH_ENABLED", str(wiki_enabled))
    wiki = AsyncMock(return_value=[])
    monkeypatch.setattr(AnswerEngine, "_wiki_sources", wiki)

    response, _, _, _ = await _run_with_progress(
        monkeypatch,
        SearchRequest(
            query=QUESTION, search_answer_profile_id="profile-a", generate_answer=generate_answer
        ),
        flow=flow,
    )

    assert wiki.await_count == int(flow == EXPANDED_FLOW and wiki_enabled)
    assert response.citations


@pytest.mark.parametrize("flow", [BASIC_FLOW, EXPANDED_FLOW])
async def test_required_documents_are_searched_alone_and_added_to_the_evidence(
    monkeypatch: MonkeyPatch, flow: AnswerFlow
) -> None:
    """必ず根拠に渡す文書（#6051）は、その文書に絞った同じ検索の根拠を本体の検索の根拠に足す。

    本体の検索は範囲を絞らず、選んだ文書の chunk を返さなくても、その chunk が根拠に入る。
    """
    import json

    from app.schemas.search import RetrievedChunk, SearchMode

    selected = _doc_chunk("doc-selected", "合成の選んだ資料の本文。", file_name="selected.md")

    class ScopedOracle(SavingOracle):
        async def hybrid_search(
            self,
            query: str,
            embedding: list[float],
            top_k: int,
            mode: SearchMode = SearchMode.HYBRID,
            filters: dict[str, str] | None = None,
        ) -> list[RetrievedChunk]:
            self.filters.append(dict(filters or {}))
            if "include_document_ids" in (filters or {}):
                return [selected]
            return self.chunks[:1]

    oracle = ScopedOracle()
    response, steps, _, _ = await _run_with_progress(
        monkeypatch,
        SearchRequest(
            query=QUESTION,
            filters={
                "exclude_document_ids": '["doc-excluded"]',
                "large_category": "経理",
                "small_category": '["旅費"]',
            },
            required_document_ids=["doc-selected"],
        ),
        flow=flow,
        oracle=oracle,
    )

    assert {c.document_id for c in response.citations} == {"doc-1", "doc-selected"}
    assert response.answer
    included = [f for f in oracle.filters if "include_document_ids" in f]
    assert included and all(
        json.loads(f["include_document_ids"]) == ["doc-selected"] for f in included
    )
    # 本体の検索も、選んだ文書に絞った検索も、除外した資料を除く。
    assert all(json.loads(f["exclude_document_ids"]) == ["doc-excluded"] for f in oracle.filters)
    # 分類は本体の検索だけを絞る。選んだ文書は分類の外でも必ず根拠に渡す（#7271）。
    main = [f for f in oracle.filters if "include_document_ids" not in f]
    assert main and all({"large_category", "small_category"} <= f.keys() for f in main)
    assert not any({"large_category", "small_category"} & f.keys() for f in included)
    assert response.diagnostics.answer["selected_documents"] == {
        "document_count": 1,
        "chunk_count": 1,
    }
    # 工程の知らせは本体の検索の 1 回分だけ（選んだ文書に絞った検索は知らせない）。
    assert steps.count(("answer", "started")) == 1


async def test_resend_source_reaches_the_saved_answer_record(monkeypatch: MonkeyPatch) -> None:
    """送り直しの元の回答の trace は、回答の記録の保存まで届く（結び付けに使う。#6058）。"""
    for source in (None, "trace-first"):
        _, _, _, oracle = await _run_with_progress(
            monkeypatch, SearchRequest(query=QUESTION, resend_of_trace_id=source)
        )
        assert oracle.saved[-1]["resend_of_trace_id"] == source


@pytest.mark.parametrize(
    ("guide", "key", "expected"),
    [
        ({GUIDE_LOAD_FAILED_KEY: True}, GUIDE_LOAD_FAILED_KEY, True),
        (
            {
                "guide_id": "guide-a",
                "title": "合成のガイド",
                "revision": 1,
                "decision": "clarify",
                "short_answer": "条件 A を教えてください。",
                "unknown_conditions": [{"id": "a", "label": "条件 A"}],
            },
            "guide",
            {
                "guide_id": "guide-a",
                "title": "合成のガイド",
                "revision": 1,
                "decision": "clarify",
                "unknown_conditions": [{"id": "a", "label": "条件 A"}],
            },
        ),
    ],
    ids=["load_failed", "clarify"],
)
async def test_expanded_search_without_an_answer_keeps_the_guide_state(
    monkeypatch: MonkeyPatch, guide: dict[str, Any], key: str, expected: object
) -> None:
    """回答を作らない「拡張あり」の検索でも、業務ガイドの失敗・足りない条件を画面に伝える（#7456）。"""
    response, _, _, _ = await _run_with_progress(
        monkeypatch,
        SearchRequest(query=QUESTION, generate_answer=False),
        flow=EXPANDED_FLOW,
        guide=guide,
    )

    assert response.citations
    assert response.diagnostics is not None
    assert response.diagnostics.model_dump()["answer"][key] == expected
