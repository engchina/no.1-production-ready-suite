"""回答の経路（#5332）。合成の質問と stub の依存で確かめる。

RAG 検索（画面の `/api/search`・`/stream`・検索だけ）は基本の RAG（⑤⑥ 検索と文脈の補完 →
⑧ 回答）で、登録済みQ&A・業務ガイドの照合（③）・⑦ 根拠の拡張をしない。RAG チャット・品質評価・
業務ガイドの下書きの試答・MCP は ③・FAQ・⑦ を含む経路。⑤⑥ と ⑧ は両方の経路で同じ関数を通る。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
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
from app.schemas.evaluation import EvaluationCase, EvaluationTurn
from app.schemas.search import SearchRequest, SearchResponse
from tests.support import AsgiTestClient
from tests.test_answer_engine import FakeGenAi, SavingOracle, _doc_chunk, _run_with_progress
from tests.test_entry_order import _install

pytestmark = pytest.mark.usefixtures("system_access")

QUESTION = "合成の登録方法は？"


def _response() -> SearchResponse:
    return SearchResponse(answer="", citations=[], trace_id="trace-flow", elapsed_ms=1.0)


def test_search_route_uses_the_basic_flow(monkeypatch: MonkeyPatch) -> None:
    from app.main import app

    captured: list[object] = []

    async def fake_run(request: SearchRequest, **options: Any) -> SearchResponse:
        captured.append(options.get("flow"))
        return _response()

    monkeypatch.setattr(search_route, "_run_search_with_timeout", fake_run)
    response = AsgiTestClient(app).post("/api/search", json={"query": QUESTION})

    assert response.status_code == 200
    assert captured == [BASIC_FLOW]


def test_search_stream_route_uses_the_basic_flow(monkeypatch: MonkeyPatch) -> None:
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
    response = AsgiTestClient(app).post("/api/search/stream", json={"query": QUESTION})

    assert response.status_code == 200
    assert captured == [("resolve", BASIC_FLOW), ("pipeline", BASIC_FLOW)]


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


@pytest.mark.parametrize(
    ("answer_mode", "expected_flow"),
    [("chat", EXPANDED_FLOW), ("search", BASIC_FLOW)],
    ids=["chat", "search"],
)
async def test_evaluation_answer_mode_selects_one_flow(
    monkeypatch: MonkeyPatch, answer_mode: Any, expected_flow: AnswerFlow
) -> None:
    """品質評価の回答の方法（#5340）は 1 つの経路を選び、入口の解決と pipeline に同じ値を渡す。"""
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
        top_k=5,
        search_answer_profile_id="bv-1",
        answer_mode=answer_mode,
    )

    assert metrics.error_count == 0
    assert {flow for _, flow in captured} == {expected_flow}
    assert ("resolve", expected_flow) in captured
    assert ("pipeline", expected_flow) in captured


async def test_search_answer_mode_joins_turns_into_one_question() -> None:
    """RAG 検索の方法（#5340）は往復を持たないので、最初の質問と返答をつないで 1 問で送る。"""
    sent: list[tuple[str, dict[str, str], object]] = []

    class Pipeline:
        async def run(self, request: SearchRequest, *_args: Any, **kwargs: Any) -> SearchResponse:
            sent.append((request.query, dict(request.conditions), kwargs.get("history")))
            return _response()

    case = EvaluationCase(
        id="row-2",
        query=QUESTION,
        conditions={"region": "A"},
        turns=[EvaluationTurn(reply="合成の返答", conditions={"period": "B"})],
    )
    metrics = await evaluation_module.EvaluationRunner(pipeline=Pipeline()).run(
        cases=[case], top_k=5, answer_mode="search"
    )

    assert sent == [(f"{QUESTION}\n合成の返答", {"region": "A", "period": "B"}, None)]
    assert len(metrics.case_results[0].turn_results) == 1

    sent.clear()
    await evaluation_module.EvaluationRunner(pipeline=Pipeline()).run(
        cases=[case], top_k=5, answer_mode="chat"
    )
    assert [query for query, _, _ in sent] == [QUESTION, "合成の返答"]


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


@pytest.mark.parametrize("only", [True, False])
async def test_selected_wiki_sources_alone_or_with_search(
    monkeypatch: MonkeyPatch, only: bool
) -> None:
    """選んだ原文だけで答えるとき(#5981)は、検索・自動の Wiki 検索・根拠の拡張をしない。"""
    from dataclasses import dataclass

    from app.rag.wiki_explorer import WikiHandoff
    from app.schemas.search import RetrievedChunk

    @dataclass(frozen=True)
    class Handoff(WikiHandoff):
        async def recheck(
            self, oracle: Any, filters: Any
        ) -> None:  # 権限・版の照合し直しは別のテスト
            return None

    selected = RetrievedChunk(
        chunk_id="selected-1",
        document_id="selected-doc",
        file_name="synthetic-selected.md",
        text="合成の選んだ原文。",
        score=0.0,
        metadata={"chunk_set_id": "cs-selected", "chunk_index": 0},
    )
    monkeypatch.setenv("RAG_WIKI_SEARCH_ENABLED", "true")
    wiki = AsyncMock(return_value=[])
    monkeypatch.setattr(AnswerEngine, "_wiki_sources", wiki)
    calls: list[str] = []
    _spy(monkeypatch, answering, "_expand_evidence", calls)
    _spy(monkeypatch, AnswerEngine, "_search_expansions", calls)

    response, _, _, _ = await _run_with_progress(
        monkeypatch,
        SearchRequest(query=QUESTION, search_answer_profile_id="profile-a"),
        flow=EXPANDED_FLOW,
        wiki_handoff=Handoff("profile-a", (), (selected,), only=only),
    )

    origins = {c.chunk_id: c.metadata.get("wiki_handoff_origin") for c in response.citations}
    assert origins["selected-1"] == "selected"
    if only:
        # 根拠は選んだ原文だけ。自動の Wiki 検索・検索拡張・根拠の拡張は始めない。
        assert set(origins) == {"selected-1"}
        assert wiki.await_count == 0 and not [name for name in calls if name]
    else:
        assert "additional" in origins.values() and wiki.await_count == 1


@pytest.mark.parametrize(
    ("only", "head_score", "origin"),
    [
        (True, None, "document_head"),
        (False, None, "document_head"),
        (False, 0.0, "document_head"),
        (False, 0.99, "additional"),
    ],
    ids=["only", "mix", "mix-dropped-candidate", "mix-searched"],
)
async def test_the_document_head_is_not_marked_as_searched(
    monkeypatch: MonkeyPatch, only: bool, head_score: float | None, origin: str
) -> None:
    """背景として足した文書の先頭の chunk を「追加で検索」と区別する（#7056・#7072）。

    検索の候補に入っても、関連度の下限で落ちて足し直したものは文書の先頭（``head_score`` は候補に
    入れたときの rerank の関連度）。検索の根拠として残ったものは「追加で検索」のまま。
    """
    from dataclasses import dataclass

    from app.rag.wiki_explorer import WikiHandoff
    from app.schemas.search import RetrievedChunk

    @dataclass(frozen=True)
    class Handoff(WikiHandoff):
        async def recheck(self, oracle: Any, filters: Any) -> None:
            return None

    def chunk(chunk_id: str, text: str, index: int) -> RetrievedChunk:
        return RetrievedChunk(
            chunk_id=chunk_id,
            document_id="selected-doc",
            file_name="synthetic-selected.md",
            text=text,
            score=0.0,
            metadata={"chunk_set_id": "cs-selected", "chunk_index": index},
        )

    head = chunk("head-0", "合成の題名。", 0)

    class HeadOracle(SavingOracle):
        async def hybrid_search(self, *args: Any, **kwargs: Any) -> list[RetrievedChunk]:
            found = await super().hybrid_search(*args, **kwargs)
            return found if head_score is None else [*found, head]

        async def retrieval_document_first_chunk(
            self, filters: dict[str, str], *, document_id: str, chunk_set_id: str
        ) -> RetrievedChunk | None:
            if document_id == "selected-doc":
                return head
            return await super().retrieval_document_first_chunk(
                filters, document_id=document_id, chunk_set_id=chunk_set_id
            )

    async def rerank(
        self: Any, query: str, documents: list[str], top_n: int
    ) -> list[tuple[int, float]]:
        scores = [head_score or 0.0 if head.text in text else 0.9 for text in documents]
        return sorted(enumerate(scores), key=lambda row: -row[1])[:top_n]

    monkeypatch.setattr(FakeGenAi, "rerank", rerank)
    # コンパートメントが無いと rerank をせず、候補は下限で落ちない。
    monkeypatch.setenv("PLATFORM_OCI_COMPARTMENT_ID", "ocid1.compartment.oc1..example")
    response, _, _, _ = await _run_with_progress(
        monkeypatch,
        SearchRequest(query=QUESTION, search_answer_profile_id="profile-a"),
        flow=EXPANDED_FLOW,
        wiki_handoff=Handoff(
            "profile-a", (), (chunk("selected-1", "合成の選んだ原文。", 1),), only=only
        ),
        oracle=HeadOracle(),
    )

    origins = {c.chunk_id: c.metadata.get("wiki_handoff_origin") for c in response.citations}
    assert origins["selected-1"] == "selected" and origins["head-0"] == origin
    assert ("additional" in origins.values()) is not only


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
            filters={"exclude_document_ids": '["doc-excluded"]'},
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
    assert [f for f in oracle.filters if "include_document_ids" not in f]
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
