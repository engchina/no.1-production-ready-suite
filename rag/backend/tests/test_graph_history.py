"""履歴では、公開版を確かめられない Graph の根拠と診断を隠す。"""

from hashlib import sha256
from unittest.mock import AsyncMock, Mock

import pytest

from app.clients import graph_query
from app.clients.graph_query import GraphHead, GraphSource
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag import graph_history as history
from app.rag.graph_search import item_key
from app.rag.saved_evidence import withhold_saved_answer, withhold_unreadable
from app.rag.search_answer_profile_config import (
    dump_search_answer_profile_config,
    parse_search_answer_profile_config,
    resolve_search_answer_profile_settings,
)
from app.rag.stored_answer import stored_citation
from app.schemas.search import RetrievedChunk


@pytest.mark.parametrize(
    "wiki,graph", [(False, False), (True, False), (False, True), (True, True), (None, None)]
)
def test_profile_choices_are_independent(wiki: bool | None, graph: bool | None) -> None:
    query = {} if wiki is None else {"wiki_search_enabled": wiki, "graph_search_enabled": graph}
    original = parse_search_answer_profile_config({"query": query})
    stored = parse_search_answer_profile_config(dump_search_answer_profile_config(original))
    settings = get_settings().model_copy(
        update={"rag_graph_search_enabled": True, "rag_wiki_search_enabled": True}
    )
    resolved, _ = resolve_search_answer_profile_settings(settings, stored)
    assert resolved.rag_wiki_search_enabled is bool(wiki)
    assert resolved.rag_graph_search_enabled is bool(graph)


def _published(monkeypatch: pytest.MonkeyPatch, head: GraphHead, text: str) -> None:
    """公開中の Graph が写した原文と、今読める原文。"""
    hit = GraphSource("d", "v", "c", sha256("原文".encode()).hexdigest())
    chunk = RetrievedChunk(
        document_id="d", chunk_id="c", text=text, score=0, metadata={"chunk_set_id": "v"}
    )
    monkeypatch.setattr(history, "graph_head", Mock(return_value=head))
    monkeypatch.setattr(graph_query, "_sources", Mock(return_value={1: hit}))
    monkeypatch.setattr(history, "_current", Mock(return_value={"c": chunk}))


@pytest.mark.parametrize(
    "failure", ["", "missing", "scope", "version", "text", "exception", "permissions"]
)
async def test_saved_graph_sources_require_current_authorization(
    monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    db = Mock(spec=OracleClient)
    db.accessible_document_ids = AsyncMock(
        return_value={"d", "normal"} if failure != "permissions" else {"normal"}
    )
    db._run_transaction = AsyncMock(side_effect=lambda fn: fn(Mock()))
    source_id = item_key("kb", "b", "s", "d", "v", "c")
    graph = stored_citation(
        RetrievedChunk(
            document_id="d",
            chunk_id="c",
            text="原文",
            score=1,
            metadata={
                "graph_origin": "selected",
                "graph_profile_id": "p",
                "graph_source_id": source_id,
            },
        )
    )
    if failure == "missing":
        del graph.metadata["graph_source_id"]
    # 再構築で版が変わると、保存した原文の ID は見つからない。
    head = GraphHead("kb", "next" if failure == "version" else "b", "G")
    _published(monkeypatch, head, "更新後" if failure == "text" else "原文")
    if failure == "exception":
        db._run_transaction.side_effect = RuntimeError
    regular = RetrievedChunk(document_id="normal", chunk_id="2", text="通常", score=1)
    monkeypatch.setattr(
        history, "get_profile_scope", Mock(return_value={} if failure == "scope" else {"kb": "KB"})
    )
    rows = [graph, regular]
    expected = [regular] if failure else rows
    assert await withhold_unreadable(db, rows) == (expected, int(bool(failure)))
    diagnostics = [{"document_id": "d", "title": "元の名前"}]
    kept, count, filtered = await withhold_saved_answer(db, rows, diagnostics)
    assert kept == expected
    assert count == int(bool(failure))
    assert filtered == ([] if failure else diagnostics)


@pytest.mark.parametrize("manual", [False, True])
async def test_only_hand_picked_sources_depend_on_the_published_graph(
    monkeypatch: pytest.MonkeyPatch, manual: bool
) -> None:
    """自動の検索で見つけた根拠は、Graph の再構築・削除の後も文書の権限だけで見せる（D-7164）。"""
    from app.rag.answer_engine import _mark_graph_origins
    from app.rag.graph_answer import GraphAnswer

    db = Mock(spec=OracleClient)
    db.accessible_document_ids = AsyncMock(return_value={"d"})
    db._run_transaction = AsyncMock(side_effect=lambda fn: fn(Mock()))
    key = item_key("kb", "b", "s", "d", "v", "c")
    graph = RetrievedChunk(document_id="d", chunk_id="c", text="原文", score=1)
    regular = graph.model_copy(deep=True)
    if manual:
        # 原文を選んで質問できた頃（#7188 より前）の会話に保存された印。
        graph.metadata |= {
            "graph_origin": "selected",
            "graph_profile_id": "p",
            "graph_source_id": key,
        }
    else:
        _mark_graph_origins([graph], GraphAnswer({}, [graph]))
        assert graph.metadata["graph_origin"] == "retrieved"
    saved = stored_citation(graph)
    monkeypatch.setattr(history, "get_profile_scope", Mock(return_value={"kb": "KB"}))
    _published(monkeypatch, GraphHead("kb", "b", "G"), "原文")
    assert await withhold_unreadable(db, [saved, regular]) == ([saved, regular], 0)
    monkeypatch.setattr(history, "graph_head", Mock(return_value=None))
    expected = ([regular], 1) if manual else ([saved, regular], 0)
    assert await withhold_unreadable(db, [saved, regular]) == expected
    db.accessible_document_ids.return_value = set()
    assert await withhold_unreadable(db, [saved, regular]) == ([], 2)
