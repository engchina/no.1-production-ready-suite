"""公開 Graph で見つけた原文を、rerank の後の根拠へ渡す（D-7164・#7742）。"""

import json
from collections.abc import Callable
from dataclasses import replace
from hashlib import sha256
from typing import Any, cast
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
from tests.search_expansion_support import search_with_expansions
from tests.test_answer_engine import FakeGenAi, FakeOracle, _chunk, _fake_llm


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
    monkeypatch.setattr(ga, "_fetch_all", data.rows)
    monkeypatch.setattr(ga, "_oracle_retrieval_where", Mock(return_value=("1=1", {})))
    monkeypatch.setattr(graph_lookup, "graph_head", data.head)
    monkeypatch.setattr(graph_lookup, "query_graph", data.query)
    # 件数で切る前の絞り込みは `test_graph_query.py` で確かめる。ここでは何も除かない。
    data.usable.return_value.keep = lambda hits: hits
    monkeypatch.setattr(graph_lookup, "usable", data.usable)
    monkeypatch.setattr(graph_lookup, "saved_summaries", Mock(return_value={}))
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
    # 候補を件数で切る前にも、同じ検索条件で除く（#7221）。
    db.usable.assert_called_once_with(db.conn, _head("A"), filters, {})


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


@pytest.mark.parametrize("case", ["ok", "unreadable", "hidden_edge", "beyond_limit"])
async def test_relations_reach_the_chat_only_with_readable_originals(
    db: Mock, case: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """見つかった関係は、根拠の原文を今も全部読めるときだけ渡す（D-7164）。"""
    text = "起点 -> 終点: 合成の関係"
    db.query.return_value = GraphHits([_hit(1)], [1, 2], {7: text, 8: "見えない関係"})
    both = (*db.edge.evidence, auth.Evidence("doc2", "v", "chunk2", "原文2", (), 2, 2))
    db.load.return_value = auth.AuthorizedGraph((), (replace(db.edge, evidence=both),), False)
    if case == "unreadable":
        del db.rows.return_value[0]
    if case == "hidden_edge":
        db.load.return_value = auth.AuthorizedGraph((), (), False)
    if case == "beyond_limit":
        monkeypatch.setattr(ga, "GRAPH_MAX_ADDED_CHUNKS", 1)
    result = await ga.graph_answer(db, _request(), depth=5, per_document=0)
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
            "beyond_limit": {"chunk1": [text]},
        }[case]
    )
    await result.recheck(db)
    if case == "beyond_limit":
        # 根拠に入らなかった根拠も、回答の前に読み直す。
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


def _many(db: Mock, monkeypatch: pytest.MonkeyPatch, count: int, backed: list[int]) -> None:
    """近い順の原文 ``count`` 件と、``backed`` の原文を 1 件ずつ根拠にする関係。"""
    found = {
        f"chunk{i}": RetrievedChunk(
            chunk_id=f"chunk{i}",
            document_id=f"doc{i}",
            text=f"原文{i}",
            score=0,
            metadata={"chunk_set_id": "v", "page_start": i, "page_end": i},
        )
        for i in range(1, count + 1)
    }
    monkeypatch.setattr(ga, "_current", lambda _conn, ids, _filters: {i: found[i] for i in ids})
    db.query.return_value = GraphHits(
        [_hit(i) for i in range(1, count + 1)], [1, 2], {i: f"関係{i}" for i in backed}
    )
    db.load.return_value = auth.AuthorizedGraph(
        (),
        tuple(
            replace(
                db.edge,
                item_id=i,
                evidence=(auth.Evidence(f"doc{i}", "v", f"chunk{i}", f"原文{i}", (), i, i),),
            )
            for i in backed
        ),
        False,
    )


async def test_added_originals_are_limited_and_the_related_ones_stay(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """上限を超えたら、関係の根拠になる原文・Graph の近い順で残す（#7742）。"""
    _many(db, monkeypatch, 14, [13, 5])
    result = await ga.graph_answer(db, _request(), depth=20, per_document=0)
    assert result
    assert [c.chunk_id for c in result.chunks] == [
        f"chunk{i}" for i in (5, 13, 1, 2, 3, 4, 6, 7, 8, 9)
    ]
    # 通常の検索の起点にもある原文は、上限に数えず、関係だけを渡す。
    held = ["chunk5", "chunk14", "other"]
    result = await ga.graph_answer(db, _request(), depth=20, per_document=0, held=held)
    assert result
    assert [c.chunk_id for c in result.chunks] == [
        f"chunk{i}" for i in (5, 13, 1, 2, 3, 4, 6, 7, 8, 9, 10, 14)
    ]
    assert result.chunks[0].metadata["graph_relations"] == ["関係5"]


async def test_originals_outside_the_chosen_pages_are_not_used(
    db: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    _many(db, monkeypatch, 3, [3])
    pages = json.dumps([{"document_id": "doc2", "page_start": 1, "page_end": 9}])
    request = _request(filters={"knowledge_base_id": "A", "page_ranges": pages})
    result = await ga.graph_answer(db, request, depth=5, per_document=0)
    assert result and [c.chunk_id for c in result.chunks] == ["chunk2"]


def _normal(chunk_id: str = "chunk1", document_id: str = "doc1") -> RetrievedChunk:
    return RetrievedChunk(
        chunk_id=chunk_id,
        document_id=document_id,
        text="原文1",
        score=1,
        metadata={"chunk_set_id": "v", "retrieval_mode": "hybrid", "chunk_index": 0},
    )


def _subject(db: Mock, hits: list[RetrievedChunk], *, enabled: bool = True) -> Any:
    db.search_many = AsyncMock(return_value=[SearchHits(hits)])
    genai = Mock()
    genai.embed = AsyncMock(return_value=[[1.0]])
    return engine.AnswerEngine(
        Settings(
            oci_compartment_id="ocid1.compartment.oc1..example",
            rag_hybrid_search_backend="oracle_hybrid_index",
            rag_graph_search_enabled=enabled,
            rag_reference_expansion_enabled=False,
            rag_entity_expansion_enabled=False,
        ),
        oracle=db,
        genai=genai,
    )


@pytest.mark.parametrize("enabled,fail", [(False, False), (True, True), (True, False)])
async def test_engine_adds_graph_originals_once_after_rerank_and_keeps_regular_sources(
    db: Mock, enabled: bool, fail: bool
) -> None:
    if fail:
        db.query.side_effect = RuntimeError("取得に失敗")
    subject = _subject(db, [_normal()], enabled=enabled)
    state = engine._SearchState()
    first, again = [
        await search_with_expansions(
            subject, _request(), state, retrieval_queries=["起点"], defer_context=True
        )
        for _ in range(2)
    ]
    assert db.query.call_count == int(enabled)
    # rerank の候補は、Graph を使っても通常の検索だけ。
    assert [c.chunk_uid for c in first.child_chunks] == ["chunk1"]
    assert again.expansion_chunks == []
    if enabled and not fail:
        assert [c.chunk_uid for c in first.expansion_chunks] == ["chunk1", "chunk2"]
        assert all("graph_expansion" in c.metadata for c in first.expansion_chunks)
        assert state.chunks["chunk1"].metadata["retrieval_mode"] == "hybrid"
        assert state.retrieval_channels["chunk2"] == {"graph"}
    else:
        assert first.expansion_chunks == []
        assert set(state.chunks) == {"chunk1"}


async def test_engine_records_a_partial_graph_failure_and_keeps_the_found_sources(
    db: Mock,
) -> None:
    db.scope.return_value = {"A": "合成", "B": "合成"}
    db.query.side_effect = [RuntimeError("合成の失敗"), GraphHits([_hit(2)], [], {})]
    state = engine._SearchState()
    result = await search_with_expansions(
        _subject(db, [_normal()]), _request(), state, retrieval_queries=["起点"], defer_context=True
    )
    assert [c.chunk_uid for c in result.expansion_chunks] == ["chunk2"]
    assert "graph" in json.dumps(state.degraded_steps())
    # 起点が 0 件なら根拠なしになるので、Graph を探さない。
    db.query.reset_mock()
    await search_with_expansions(
        _subject(db, []),
        _request(),
        engine._SearchState(),
        retrieval_queries=["起点"],
        defer_context=True,
    )
    db.query.assert_not_called()


@pytest.mark.parametrize("enabled", [False, True])
async def test_related_originals_below_the_relevance_floor_reach_the_model(
    db: Mock, monkeypatch: pytest.MonkeyPatch, enabled: bool
) -> None:
    """関係を 2 段たどる原文は、rerank の点が下限未満でも、関係と一緒に渡す（#7742）。"""
    import rag_engine.adapters.oci as engine_oci

    def original(number: int, text: str) -> RetrievedChunk:
        chunk = _chunk(f"doc-{number}:c1", text, 1)
        return chunk.model_copy(
            update={
                "document_id": f"doc-{number}",
                "file_name": f"synthetic-{number}.txt",
                "metadata": {
                    **chunk.metadata,
                    "chunk_strategy": "fixed",
                    "parent_text": "",
                    "chunk_set_id": "v",
                    "chunk_group_id": f"g{number}",
                    "source_record_refs_json": json.dumps([{"record_id": f"r{number}", "page": 1}]),
                },
            }
        )

    chain = {
        c.chunk_id: c
        for c in (
            original(1, "部品甲は装置乙に使います。受注番号を入力し、登録ボタンを押します。"),
            original(2, "装置乙は製品丙に組み込みます。"),
            original(3, "製品丙は拠点丁だけで扱います。"),
        )
    }
    texts = {1: "部品甲 -> 装置乙", 2: "装置乙 -> 製品丙", 3: "製品丙 -> 拠点丁"}
    sources = [
        GraphSource(c.document_id, "v", c.chunk_id, sha256(c.text.encode()).hexdigest())
        for c in chain.values()
    ]
    monkeypatch.setattr(ga, "_current", lambda _conn, ids, _filters: {i: chain[i] for i in ids})
    db.query.return_value = GraphHits(sources, [1, 2], texts)
    db.load.return_value = auth.AuthorizedGraph(
        (),
        tuple(
            replace(
                db.edge,
                item_id=number,
                evidence=(
                    auth.Evidence(c.document_id, "v", c.chunk_id, c.text, (), number, number),
                ),
            )
            for number, c in zip(texts, chain.values(), strict=True)
        ),
        False,
    )

    class Oracle(FakeOracle):
        """2 段先の原文(doc-3)は通常の検索にも当たるが、質問の言葉が無いので点が低い。"""

        _run_transaction = staticmethod(db._run_transaction)

        async def hybrid_search(self, *_: Any, **__: Any) -> list[RetrievedChunk]:
            return [chain["doc-1:c1"], chain["doc-3:c1"]]

        async def context_group_siblings(self, *_: Any, **__: Any) -> list[RetrievedChunk]:
            return []

        async def retrieval_document_first_chunk(
            self, *_: Any, document_id: str, **__: Any
        ) -> RetrievedChunk | None:
            return chain[f"{document_id}:c1"]

    class GenAi(FakeGenAi):
        def __init__(self) -> None:
            self.ranked: list[str] = []

        async def rerank(
            self, query: str, documents: list[str], top_n: int
        ) -> list[tuple[int, float]]:
            self.ranked += documents
            return sorted(
                ((i, 0.9 if "部品甲" in text else 0.1) for i, text in enumerate(documents)),
                key=lambda item: -item[1],
            )

    prompts: list[str] = []

    def llm(system: str, prompt: str, settings: Any, schema: type, **options: Any) -> Any:
        prompts.append(prompt)
        return _fake_llm(system, prompt, settings, schema, **options)

    monkeypatch.setattr(engine_oci, "parse_text_response", llm)
    genai = GenAi()
    outcome = await engine.AnswerEngine(
        Settings(
            rag_graph_search_enabled=enabled,
            rag_rerank_min_relevance_score=0.3,
            oci_compartment_id="synthetic-compartment",
        ),
        oracle=cast(Any, Oracle()),
        genai=cast(Any, genai),
    ).run(_request(query="部品甲が止まると、どの拠点に影響しますか？"))

    given = "\n".join(prompts)
    # Graph の原文は rerank にかけない。通常の検索の 2 段先の原文は、下限未満で外れる。
    assert any("製品丙は拠点丁" in text for text in genai.ranked)
    assert not any("装置乙は製品丙" in text for text in genai.ranked)
    cited = [c.chunk_id for c in outcome.citations]
    assert len(cited) == len(set(cited))
    if not enabled:
        assert cited == ["doc-1:c1"]
        assert "装置乙は製品丙" not in given and "製品丙は拠点丁" not in given
        return
    assert set(cited) == set(chain)
    for number, chunk in zip(texts, chain.values(), strict=True):
        assert chunk.text in given
        assert texts[number] in given
    assert all(c.metadata["graph_origin"] == "retrieved" for c in outcome.citations)
