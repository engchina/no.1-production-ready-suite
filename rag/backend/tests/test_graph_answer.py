"""公開 Graph から通常の検索候補へ原文だけを渡す。"""

from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

from app.clients import graph_authorized as auth
from app.clients.oracle import SearchHits
from app.config import Settings
from app.rag import answer_engine as engine
from app.rag import graph_answer as ga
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


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> Mock:
    data = Mock()
    data.scope.return_value = {"A": "合成", "C": "他"}

    def refs(i: int) -> tuple[auth.Evidence, ...]:
        return (auth.Evidence("doc" + str(i), "v", "chunk" + str(i), "原文" + str(i), (), i, i),)

    nodes = tuple(
        auth.AuthorizedNode("A", "合成", "b", i, None, None, refs(i), label, "primary")
        for i, label in enumerate(("起点", "終点"), 1)
    )
    edge = auth.AuthorizedEdge("A", "合成", "b", 1, None, None, refs(1), 1, 2)
    data.load.return_value = auth.AuthorizedGraph(nodes, (edge,), False)
    data.rows.return_value = [
        dict(
            chunk_id=r.chunk_id,
            chunk_set_id=r.chunk_set_id,
            document_id=r.document_id,
            chunk_text=r.text,
            chunk_index=0,
            metadata_json={},
        )
        for r in (refs(2)[0], refs(1)[0])
    ]
    monkeypatch.setattr(ga, "get_profile_scope", data.scope)
    monkeypatch.setattr(ga, "load_authorized_graph", data.load)
    monkeypatch.setattr(ga, "_fetch_all", data.rows)
    monkeypatch.setattr(ga, "_oracle_retrieval_where", Mock(return_value=("1=1", {})))

    async def transaction(op: Callable[..., Any]) -> Any:
        return op(data.conn)

    data._run_transaction = transaction
    return data


async def test_current_originals_only_and_profile_intersection(db: Mock) -> None:
    result = await ga.graph_answer(db, _request(), depth=10, per_document=0)
    assert result
    assert [r.text for r in result.chunks] == ["原文1", "原文2"]
    assert [r.metadata["chunk_set_id"] for r in result.chunks] == ["v", "v"]
    db.scope.assert_called_once_with(db.conn, "profile", for_answer=True)
    db.load.assert_called_once_with(
        db.conn, knowledge_base_ids=["A"], filters={"knowledge_base_id": "A", "as_of": "2026-01-01"}
    )
    await result.recheck(db)
    db.scope.return_value = {}
    with pytest.raises(ga.GraphSourcesChanged):
        await result.recheck(db)


@pytest.mark.parametrize(
    "attrs",
    [
        {"filters": {"knowledge_base_id": ""}},
        {"filters": {"knowledge_base_id": "B"}},
        {"filters": {}, "knowledge_base_ids": ["B"]},
        {"filters": {"knowledge_base_id": "A", "document_id": "doc1"}},
        {"filters": {"knowledge_base_id": "A", "page_number_min": "1"}},
        {"filters": {"knowledge_base_id": "A", "chunk_set_id": "v"}},
        {"search_answer_profile_id": None},
    ],
)
async def test_unsupported_or_empty_scope_never_opens_graph(
    db: Mock, attrs: dict[str, object]
) -> None:
    assert not await ga.graph_answer(db, _request(**attrs), depth=5, per_document=0)
    db.load.assert_not_called()


@pytest.mark.parametrize("key", ["chunk_text", "chunk_set_id", "document_id"])
async def test_stale_or_mismatched_originals_are_rejected(db: Mock, key: str) -> None:
    db.rows.return_value[0][key] = "changed"
    with pytest.raises(ga.GraphSourcesChanged):
        await ga.graph_answer(db, _request(), depth=5, per_document=0)


async def test_path_change_invalidates_originals_even_if_source_is_still_readable(db: Mock) -> None:
    graph = db.load.return_value
    result = await ga.graph_answer(db, _request(), depth=5, per_document=1)
    assert result
    db.load.return_value = auth.AuthorizedGraph(graph.nodes, (), False)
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
        db.load.side_effect = RuntimeError("取得に失敗")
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
    assert db.load.call_count == int(enabled)
    if enabled and not fail:
        assert set(state.chunks) == {"chunk1", "chunk2"}
        assert state.chunks["chunk1"].metadata["retrieval_mode"] == "hybrid"
        assert state.retrieval_channels["chunk2"] == {"graph"}
        assert state.retrieval_stages[0]["selected_ids"] == ["chunk1", "chunk2"]
    else:
        assert set(state.chunks) == {"chunk1"}


async def test_selected_version_is_reread_and_not_subject_to_automatic_switch(db: Mock) -> None:
    from fastapi import HTTPException

    from app.rag.graph_search import _id
    from app.schemas.chat import ChatMessageRequest

    source_id = _id(db.load.return_value.nodes[0], "s", "doc1", "v", "chunk1")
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

    from app.rag.graph_search import _id

    keys = tuple(
        _id(node, "s", node.evidence[0].document_id, "v", node.evidence[0].chunk_id)
        for node in db.load.return_value.nodes
    )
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
    from app.rag.graph_search import _id

    modes: list[bool] = []

    def fetch(*_args: object) -> object:
        modes.append(lobs_as_values_enabled())
        return db.rows.return_value

    db.rows.side_effect = fetch
    req = _request()
    source_id = _id(db.load.return_value.nodes[0], "s", "doc1", "v", "chunk1")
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
