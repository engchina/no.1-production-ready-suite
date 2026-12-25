"""公開 Graph から通常の検索候補へ原文だけを渡す（D-7164）。"""

import json
from collections.abc import Callable
from dataclasses import replace
from hashlib import sha256
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

from app.clients import graph_authorized as auth
from app.clients import graph_query
from app.clients.graph_query import GraphHead, GraphHits, GraphSource, source_key
from app.clients.oracle import SearchHits
from app.config import Settings
from app.rag import answer_engine as engine
from app.rag import graph_answer as ga
from app.rag import graph_lookup
from app.schemas.search import RetrievedChunk, SearchRequest


def _request(**attrs: object) -> SearchRequest:
    return SearchRequest.model_validate(
        {
            "query": "起点",
            "search_answer_profile_id": "profile",
            "filters": {"knowledge_base_id": "A,B", "as_of": "2026-01-01"},
            **attrs,
        }
    )


def _hit(i: int) -> GraphSource:
    return GraphSource(f"doc{i}", "v", f"chunk{i}", sha256(f"原文{i}".encode()).hexdigest())


def _head(kb: str) -> GraphHead:
    return GraphHead(kb, "b", "G")


def _key(i: int) -> str:
    return source_key(_head("A"), _hit(i))


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    data = Mock()
    data.scope.return_value = {"A": "合成", "C": "他"}
    refs = {i: auth.Evidence(f"doc{i}", "v", f"chunk{i}", f"原文{i}", (), i, i) for i in (1, 2)}
    data.edge = auth.AuthorizedEdge("A", "合成", "b", 7, None, None, (refs[1],), 1, 2)
    data.load.return_value = auth.AuthorizedGraph((), (data.edge,), False)
    data.rows.return_value = [
        dict(
            chunk_id=r.chunk_id,
            chunk_set_id=r.chunk_set_id,
            document_id=r.document_id,
            chunk_text=r.text,
            chunk_index=0,
            metadata_json={},
        )
        for r in (refs[2], refs[1])
    ]
    data.head.side_effect = lambda _conn, kb: _head(kb) if kb != "C" else None
    data.query.return_value = GraphHits([_hit(1), _hit(2)], [], {})
    monkeypatch.setattr(ga, "get_profile_scope", data.scope)
    monkeypatch.setattr(ga, "load_authorized_graph", data.load)
    monkeypatch.setattr(ga, "graph_head", data.head)
    monkeypatch.setattr(ga, "_fetch_all", data.rows)
    monkeypatch.setattr(ga, "_oracle_retrieval_where", Mock(return_value=("1=1", {})))
    monkeypatch.setattr(graph_lookup, "graph_head", data.head)
    monkeypatch.setattr(graph_lookup, "query_graph", data.query)
    monkeypatch.setattr(graph_lookup, "with_same_names", lambda _conn, _head, nodes: set(nodes))
    copied = {i: _hit(i) for i in (1, 2)}
    monkeypatch.setattr(graph_query, "_sources", lambda _conn, _head, ids=None: copied)

    async def transaction(op: Callable[..., Any]) -> Any:
        return op(data.conn)

    data._run_transaction = transaction
    return data


async def test_finds_originals_in_the_profile_and_requested_scope_only(db: Mock) -> None:
    result = await ga.graph_answer(db, _request(), depth=10, per_document=0)
    assert result and result.error is None
    assert [r.text for r in result.chunks] == ["原文1", "原文2"]
    db.scope.assert_called_once_with(db.conn, "profile", for_answer=True)
    # 要求（A・B）とプロファイル（A・C）の積だけを、KB ごとに 1 回探す。
    db.query.assert_called_once_with(db.conn, _head("A"), "起点", limit=40)
    await result.recheck(db)
    db.query.assert_called_once()
    del db.rows.return_value[0]
    with pytest.raises(ga.GraphSourcesChanged):
        await result.recheck(db)


@pytest.mark.parametrize(
    "attrs",
    [
        {"filters": {"knowledge_base_id": ""}},
        {"filters": {"knowledge_base_id": "B"}},
        {"filters": {}, "knowledge_base_ids": ["B"]},
        {"search_answer_profile_id": None},
    ],
)
async def test_empty_scope_never_queries_a_graph(db: Mock, attrs: dict[str, object]) -> None:
    assert not await ga.graph_answer(db, _request(**attrs), depth=5, per_document=0)
    db.query.assert_not_called()


async def test_file_scope_is_applied_when_the_originals_are_read_again(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    where = Mock(return_value=("1=1", {}))
    monkeypatch.setattr(ga, "_oracle_retrieval_where", where)
    filters = {"knowledge_base_id": "A", "document_id": "doc2"}
    del db.rows.return_value[1]
    result = await ga.graph_answer(db, _request(filters=filters), depth=5, per_document=0)
    assert result and [r.chunk_id for r in result.chunks] == ["chunk2"]
    where.assert_called_once_with(filters)


@pytest.mark.parametrize("key", ["chunk_text", "chunk_set_id", "document_id", "removed"])
async def test_changed_or_removed_original_is_dropped_without_losing_others(
    db: Mock, key: str
) -> None:
    """外した・解析し直した原文だけを、再構築しなくても使わない（D-6494・D-7164）。"""
    if key == "removed":
        del db.rows.return_value[0]
    else:
        db.rows.return_value[0][key] = "changed"
    result = await ga.graph_answer(db, _request(), depth=5, per_document=0)
    assert result and [r.chunk_id for r in result.chunks] == ["chunk1"]


async def test_graphs_are_merged_by_rank_and_one_failure_keeps_the_others(
    db: Mock, caplog: pytest.LogCaptureFixture
) -> None:
    db.scope.return_value = {"A": "合成", "B": "合成"}
    db.query.side_effect = [
        GraphHits([_hit(1), _hit(2)], [], {}),
        GraphHits([_hit(2)], [], {}),
    ]
    result = await ga.graph_answer(db, _request(), depth=5, per_document=0)
    assert result and [r.chunk_id for r in result.chunks] == ["chunk2", "chunk1"]
    failure = RuntimeError("合成の失敗")
    db.query.side_effect = [failure, GraphHits([_hit(1)], [], {})]
    result = await ga.graph_answer(db, _request(), depth=5, per_document=0)
    assert result and [r.chunk_id for r in result.chunks] == ["chunk1"]
    assert result.error is failure
    [record] = [r for r in caplog.records if r.message == "graph_query_failed"]
    assert record.__dict__["knowledge_base_id"] == "A"
    db.query.side_effect = [failure, GraphHits([], [], {})]
    with pytest.raises(RuntimeError):
        await ga.graph_answer(db, _request(), depth=5, per_document=0)


@pytest.mark.parametrize("case", ["ok", "unreadable", "hidden_edge", "beyond_depth"])
async def test_relations_reach_the_chat_only_with_readable_originals(db: Mock, case: str) -> None:
    """見つかった関係は、根拠の原文を今も全部読めるときだけ渡す（D-7164）。"""
    text = "起点 -> 終点: 合成の関係"
    db.query.return_value = GraphHits([_hit(1)], [1, 2], {7: text, 8: "見えない関係"})
    both = (*db.edge.evidence, auth.Evidence("doc2", "v", "chunk2", "原文2", (), 2, 2))
    db.load.return_value = auth.AuthorizedGraph((), (replace(db.edge, evidence=both),), False)
    if case == "unreadable":
        del db.rows.return_value[0]
    if case == "hidden_edge":
        db.load.return_value = auth.AuthorizedGraph((), (), False)
    depth = 1 if case == "beyond_depth" else 5
    result = await ga.graph_answer(db, _request(), depth=depth, per_document=0)
    assert result
    db.load.assert_called_once_with(db.conn, knowledge_base_ids=["A"], only={"A": {1, 2}})
    given = {c.chunk_id: c.metadata.get("graph_relations") for c in result.chunks}
    assert (
        given
        == {
            # 関係の根拠の原文も候補に足し、両方に関係を付ける。
            "ok": {"chunk1": [text], "chunk2": [text]},
            "unreadable": {"chunk1": None},
            "hidden_edge": {"chunk1": None},
            "beyond_depth": {"chunk1": [text]},
        }[case]
    )
    await result.recheck(db)
    if case == "beyond_depth":
        # 候補に入らなかった根拠も、回答の前に読み直す。
        del db.rows.return_value[0]
        with pytest.raises(ga.GraphSourcesChanged):
            await result.recheck(db)


def test_saved_profile_switch_must_be_true(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth, "_fetch_one", Mock(return_value={"profile_config": {}, "tenant_id_hash": None})
    )
    monkeypatch.setattr(
        auth, "_oracle_search_answer_profile_access_predicates", Mock(return_value=["1=1"])
    )
    monkeypatch.setattr(auth, "_with_tenant_bind", lambda values: values)
    monkeypatch.setattr(auth, "_with_search_answer_profile_scope_bind", lambda values: values)
    profile = Mock()
    profile.query.graph_search_enabled = False
    monkeypatch.setattr(auth, "parse_search_answer_profile_config", Mock(return_value=profile))
    assert not auth.get_profile_scope(Mock(), "profile", for_answer=True)
    profile.normalized_knowledge_base_ids.assert_not_called()


@pytest.mark.parametrize("enabled,fail", [(False, False), (True, True), (True, False)])
async def test_engine_fuses_once_before_rerank_and_preserves_regular_sources(
    db: Mock,
    enabled: bool,
    fail: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    normal = RetrievedChunk(
        chunk_id="chunk1",
        document_id="doc1",
        text="原文1",
        score=1,
        metadata={"chunk_set_id": "v", "retrieval_mode": "hybrid", "chunk_index": 0},
    )
    db.search_many = AsyncMock(return_value=[SearchHits([normal])])
    genai = Mock()
    genai.embed = AsyncMock(return_value=[[1.0]])
    if fail:
        db.query.side_effect = RuntimeError("取得に失敗")
    subject = engine.AnswerEngine(
        Settings(
            oci_compartment_id="ocid1.compartment.oc1..example",
            rag_hybrid_search_backend="oracle_hybrid_index",
            rag_graph_search_enabled=enabled,
        ),
        oracle=db,
        genai=genai,
    )
    state = engine._SearchState()
    for _ in range(2):
        await subject._search(_request(), state, retrieval_queries=["起点"], defer_context=True)
    assert "chunk1" in state.chunks
    assert db.query.call_count == int(enabled)
    if enabled and not fail:
        assert set(state.chunks) == {"chunk1", "chunk2"}
        assert state.chunks["chunk1"].metadata["retrieval_mode"] == "hybrid"
        assert state.retrieval_channels["chunk2"] == {"graph"}
        assert state.retrieval_stages[0]["selected_ids"] == ["chunk1", "chunk2"]
    else:
        assert set(state.chunks) == {"chunk1"}


async def test_engine_records_a_partial_graph_failure_and_keeps_the_found_sources(
    db: Mock,
) -> None:
    db.scope.return_value = {"A": "合成", "B": "合成"}
    db.query.side_effect = [RuntimeError("合成の失敗"), GraphHits([_hit(2)], [], {})]
    db.search_many = AsyncMock(return_value=[SearchHits([])])
    genai = Mock()
    genai.embed = AsyncMock(return_value=[[1.0]])
    subject = engine.AnswerEngine(
        Settings(
            oci_compartment_id="ocid1.compartment.oc1..example",
            rag_hybrid_search_backend="oracle_hybrid_index",
            rag_graph_search_enabled=True,
        ),
        oracle=db,
        genai=genai,
    )
    state = engine._SearchState()
    await subject._search(_request(), state, retrieval_queries=["起点"], defer_context=True)
    assert set(state.chunks) == {"chunk2"}
    assert "graph" in json.dumps(state.degraded_steps())


async def test_selected_version_is_reread_and_not_subject_to_automatic_switch(db: Mock) -> None:
    from fastapi import HTTPException

    from app.schemas.chat import ChatMessageRequest

    source_id = _key(1)
    request = ChatMessageRequest(content="合成", graph_source_id=source_id)
    assert request.graph_source_id == source_id
    filters = _request().filters
    selected = await ga.select_graph_source(db, "profile", source_id, filters)
    assert selected.only and [c.text for c in selected.chunks] == ["原文1"]
    db.scope.assert_called_once_with(db.conn, "profile")
    await selected.recheck(db, filters)
    for scope in (
        {},
        {"knowledge_base_id": "B"},
        {"knowledge_base_id": "A", "document_id": "doc2"},
    ):
        with pytest.raises(HTTPException) as error:
            await selected.recheck(db, scope)
        assert error.value.status_code == 409
    db.rows.return_value[1]["chunk_text"] = "変更"
    with pytest.raises(HTTPException):
        await selected.recheck(db, filters)
    db.rows.return_value[1]["chunk_text"] = "原文1"
    db.scope.return_value = {}
    with pytest.raises(HTTPException):
        await selected.recheck(db, filters)


async def test_unknown_source_does_not_trigger_original_reads(db: Mock) -> None:
    from fastapi import HTTPException

    with pytest.raises(HTTPException):
        await ga.select_graph_source(db, "profile", "s_" + "0" * 64, _request().filters)
    db.rows.assert_not_called()


@pytest.mark.parametrize(
    ("allowed", "conflict", "status"),
    [
        (False, None, 403),
        (True, "approved_faq_id", 422),
        (True, "wiki_sources", 422),
        (True, "wiki_run_id", 422),
        (True, "file_scope", 422),
    ],
)
async def test_chat_rejects_unauthorized_or_conflicting_graph_selection(
    monkeypatch: pytest.MonkeyPatch, allowed: bool, conflict: str | None, status: int
) -> None:
    from unittest.mock import AsyncMock

    from fastapi import HTTPException

    from app.api.routes import chat
    from app.schemas.chat import ChatMessageRequest
    from app.security.permissions import MENU_GRAPH_SEARCH

    principal = Mock()
    principal.has_permission.return_value = allowed
    monkeypatch.setattr(chat, "current_principal", Mock(return_value=principal))
    for name in (
        "get_settings",
        "_require_chat_enabled",
        "enforce_rate_limit",
        "ensure_answer_models_registered",
        "OracleClient",
    ):
        monkeypatch.setattr(chat, name, Mock())
    monkeypatch.setattr(chat, "_load_sendable_conversation", AsyncMock())
    read = AsyncMock()
    monkeypatch.setattr(chat, "select_graph_source", read)
    request = ChatMessageRequest(content="合成", graph_source_id="s_" + "0" * 64)
    if conflict:
        request = request.model_copy(update={conflict: Mock()})
    with pytest.raises(HTTPException) as error:
        await chat.stream_message("conv", request, Mock())
    assert error.value.status_code == status
    principal.has_permission.assert_called_once_with(MENU_GRAPH_SEARCH)
    read.assert_not_called()


async def test_selected_graph_sources_require_every_original(db: Mock) -> None:
    from fastapi import HTTPException

    keys = (_key(1), _key(2))
    selected = await ga.select_graph_sources(db, "profile", keys, _request().filters)
    assert [c.chunk_id for c in selected.chunks] == ["chunk1", "chunk2"]
    assert selected.chunk_sources == {"chunk1": keys[0], "chunk2": keys[1]}
    db.rows.return_value[0]["chunk_text"] = "変更"
    with pytest.raises(HTTPException):
        await selected.recheck(db, _request().filters)
    for ids in ((), (keys[0], keys[0]), (keys[0], "s_" + "0" * 64)):
        with pytest.raises(HTTPException):
            await ga.select_graph_sources(db, "profile", ids, _request().filters)


async def test_handoff_and_automatic_sources_use_one_lob_mode(db: Mock) -> None:
    from app.clients.oracle_read_stats import lobs_as_values_enabled, read_lobs_as_values

    modes: list[bool] = []

    def fetch(*_args: object) -> object:
        modes.append(lobs_as_values_enabled())
        return db.rows.return_value

    db.rows.side_effect = fetch
    req = _request()
    source_id = _key(1)
    before = lobs_as_values_enabled()
    chosen = await ga.select_graph_source(db, "profile", source_id, req.filters)
    with read_lobs_as_values():
        await chosen.recheck(db, req.filters)
        await chosen.recheck(db, req.filters)
    await chosen.recheck(db, req.filters)
    with read_lobs_as_values():
        result = await ga.graph_answer(db, req, depth=2, per_document=0)
    assert result and len(result.chunks) == 2
    assert modes == [True] * 5
    assert lobs_as_values_enabled() == before
