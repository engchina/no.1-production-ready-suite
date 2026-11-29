"""合成KB・profileで原生／従来方式の範囲と一回のRRFを確認する。"""

import json
from collections.abc import Mapping
from typing import Any, cast
from uuid import uuid4

import pytest

from app.api.routes.search import _resolve_query_context
from app.clients.native_hybrid_schema import hybrid_payload_sql
from app.clients.oracle import OracleClient
from app.config import get_settings
from app.rag.answer_engine import AnswerEngine, _SearchState
from app.rag.chunking import Chunk
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from app.schemas.search import SearchMode, SearchRequest
from tests.test_answer_scope_oracle import _indexed_document


class _Embedding:
    async def embed(self, texts: list[str], **kwargs: Any) -> list[list[float]]:
        return [[0.1] * 1536 for _ in texts]


@pytest.mark.usefixtures("oracle_db")
async def test_document_scope_index_is_visible_and_document_first() -> None:
    """tenant の指定なしでも文書を先頭列で検索できる索引を配備する（#4955）。

    範囲の解決が表の行を読まないよう、範囲の列も含める（#5241）。
    """
    oracle = OracleClient()
    rows = await oracle._fetch_all(
        "SELECT i.status, i.visibility, c.column_name, c.column_position "
        "FROM user_indexes i JOIN user_ind_columns c ON c.index_name = i.index_name "
        "WHERE i.index_name = 'RAG_CHUNKS_DOCUMENT_IDX' ORDER BY c.column_position"
    )
    assert [(row["column_name"], row["column_position"]) for row in rows] == [
        ("DOCUMENT_ID", 1),
        ("CHUNK_INDEX", 2),
        ("CHUNK_SET_ID", 3),
        ("NATIVE_SCOPE_ID", 4),
        ("CHUNK_ID", 5),
    ]
    assert all(row["status"] == "VALID" and row["visibility"] == "VISIBLE" for row in rows)


@pytest.mark.usefixtures("oracle_db")
async def test_native_text_index_keeps_numeric_words_and_vector_scope() -> None:
    from app.rag.vector_index_adapter import resolve_vector_index_adapter

    settings = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": "oracle_hybrid_index",
            "rag_vector_index_profile": "balanced",
            "oracle_vector_target_accuracy": 100,
        }
    )
    assert resolve_vector_index_adapter(settings).target_accuracy == 100
    oracle = OracleClient(settings)
    ranges = await oracle._fetch_all(
        "SELECT ixv_value FROM ctx_user_index_values "
        "WHERE ixv_index_name='RAG_CHUNKS_HYBRID_IDX' "
        "AND ixv_attribute='RANGE_SEARCH_ENABLE' AND ixv_value IS NOT NULL"
    )
    assert ranges == []
    chunks = [
        Chunk(
            text=f"syntheticquantity {quantity}",
            index=index,
            start_offset=0,
            end_offset=len(f"syntheticquantity {quantity}"),
            metadata={"page_number": index + 1},
        )
        for index, quantity in enumerate((24, 99))
    ]
    document_id = await _indexed_document(
        oracle, file_name=f"synthetic-numeric-{uuid4().hex}.txt", chunks=chunks
    )
    rankings = await oracle.search_many(
        [("24", [], SearchMode.KEYWORD), ("24", [0.1] * 1536, SearchMode.VECTOR)],
        5,
        {"document_id": document_id},
    )
    for (_, _, mode), ranking in zip(
        [("24", [], SearchMode.KEYWORD), ("24", [0.1] * 1536, SearchMode.VECTOR)],
        rankings,
        strict=True,
    ):
        failure = getattr(ranking, "failure", None)
        if failure is not None:
            raise AssertionError(f"{mode.value}: 検索に失敗しました") from failure
        status = getattr(ranking, "status", "completed")
        if status != "completed":
            diagnostics = await _empty_native_scope_diagnostics(
                oracle, document_id, {"document_id": document_id}, initial_top_k=5
            )
            pytest.fail(f"{mode.value}: status={status}, diagnostics={diagnostics}")
    assert len(rankings[0]) == 1
    assert rankings[0][0].metadata["page_number"] == 1
    assert len(rankings[1]) == 2
    assert all(item.document_id == document_id for ranking in rankings for item in ranking)


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize(
    "backend",
    [pytest.param("oracle_hybrid_index", id=f"native-scope-{i}") for i in range(4)]
    + [pytest.param("oracle_separate_sql", id="legacy")],
)
async def test_native_and_legacy_public_search_keep_scope_and_global_rrf(
    backend: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "rag_hybrid_search_backend", backend)
    oracle = OracleClient(settings)
    token = uuid4().hex[:10]
    kb = await oracle.create_knowledge_base(name=f"合成検索KB {token}")
    outside = await oracle.create_knowledge_base(name=f"合成範囲外KB {token}")
    ids = []
    for index, kb_id in enumerate([kb.id, kb.id, outside.id]):
        chunks = []
        for page in (1, 2):
            text = f"syntheticneedle {token} item {index} page {page}"
            chunks.append(
                Chunk(
                    text=text,
                    index=page - 1,
                    start_offset=0,
                    end_offset=len(text),
                    metadata={"page_number": page},
                )
            )
        ids.append(
            await _indexed_document(
                oracle,
                file_name=f"synthetic-{token}-{index}.pdf",
                chunks=chunks,
                knowledge_base_ids=[kb_id],
            )
        )
    profile = await oracle.create_search_answer_profile(
        name=f"合成検索profile {token}",
        config=SearchAnswerProfileConfig(knowledge_base_ids=[kb.id]),
    )
    request, effective, _, _ = await _resolve_query_context(
        SearchRequest(query="syntheticneedle", search_answer_profile_id=profile.id), settings
    )
    engine = AnswerEngine(effective, oracle=oracle, genai=_Embedding())  # type: ignore[arg-type]
    state = _SearchState()
    result = await engine._search(
        request,
        state,
        retrieval_queries=["syntheticneedle"],
        text_queries={"syntheticneedle": "syntheticneedle additional"},
        expand_references=False,
    )
    assert {c.metadata["document_id"] for c in result.child_chunks} == set(ids[:2])
    fusion = state.retrieval_stages[-1]["rrf"]
    # 主検索は 1 回: 原生方式は hybrid 1 本、個別 SQL 方式は vector と全文の 1 本ずつ(#5159)。
    assert [row["weight"] for row in fusion["lists"]] == pytest.approx(
        [1.0] if backend == "oracle_hybrid_index" else [0.7, 0.3]
    )
    assert [row["text_query"] for row in fusion["lists"]] == (
        ["syntheticneedle additional"]
        if backend == "oracle_hybrid_index"
        else ["", "syntheticneedle additional"]
    )
    assert all(row["status"] == "completed" for row in fusion["lists"])
    assert state.filters is not None
    scoped = {
        **state.filters,
        "document_id": ids[0],
        "page_number_min": "1",
        "page_number_max": "1",
    }
    restricted = set_audit_request_context(
        AuditRequestContext(
            allowed_document_ids=frozenset([ids[0]]),
            allowed_knowledge_base_ids=frozenset([kb.id]),
            allowed_search_answer_profile_ids=frozenset([profile.id]),
        )
    )
    try:
        searches = [
            ("syntheticneedle", [0.1] * 1536, SearchMode.VECTOR),
            ("syntheticneedle", [], SearchMode.KEYWORD),
        ]
        rankings = await oracle.search_many(searches, 10, scoped)
        for (_, _, mode), ranking in zip(searches, rankings, strict=True):
            failure = getattr(ranking, "failure", None)
            if failure is not None:
                raise AssertionError(f"{backend}/{mode.value}: 検索が失敗しました") from failure
            status = getattr(ranking, "status", "completed")
            diagnostics = (
                await _empty_native_scope_diagnostics(oracle, ids[0], scoped)
                if status == "empty" and backend == "oracle_hybrid_index"
                else None
            )
            assert status == "completed", (
                f"{backend}/{mode.value}: status={status}, diagnostics={diagnostics}"
            )
            assert len(ranking) == 1, f"{backend}/{mode.value}: count={len(ranking)}"
            assert ranking[0].document_id == ids[0]
            assert ranking[0].metadata["page_number"] == 1
        assert not await oracle.keyword_search("zzzzunmatchedzzzz", 10, scoped)
        assert not await oracle.keyword_search(
            "syntheticneedle", 10, {**scoped, "document_id": ids[2]}
        )
    finally:
        reset_audit_request_context(restricted)


async def _empty_native_scope_diagnostics(
    oracle: OracleClient,
    document_id: str,
    filters: dict[str, str],
    *,
    initial_top_k: int = 10,
) -> dict[str, object]:
    """空結果の断言を維持し、可視性と近似探索を分ける。本文・接続情報は出さない。"""
    from app.rag.vector_index_adapter import resolve_vector_index_adapter

    visibility = await oracle._fetch_all(
        """SELECT COUNT(*) AS chunks, COUNT(v.doc_rowid) AS indexed_vectors
        FROM rag_chunks c LEFT JOIN RAG_CHUNKS_HYBRID_IDX$VECTORS v ON v.doc_rowid=c.ROWID
        WHERE c.document_id=:id
          AND JSON_VALUE(c.metadata_json, '$.page_number' RETURNING NUMBER)=1""",
        {"id": document_id},
    )
    settings = oracle._settings.model_copy(
        update={"rag_vector_index_profile": "balanced", "oracle_vector_target_accuracy": 100}
    )
    exact = await OracleClient(settings).search_many(
        [("syntheticneedle", [0.1] * 1536, SearchMode.VECTOR)], initial_top_k, filters
    )
    widened = (
        await OracleClient(settings).search_many(
            [("syntheticneedle", [0.1] * 1536, SearchMode.VECTOR)], 10, filters
        )
        if initial_top_k < 10
        else exact
    )
    failure = getattr(exact[0], "failure", None)
    index_counts = await oracle._fetch_all(
        """SELECT
            (SELECT COUNT(*) FROM DR$RAG_CHUNKS_HYBRID_IDX$VR) AS stored_vectors,
            (SELECT COUNT(*) FROM RAG_CHUNKS_HYBRID_IDX$VECTORS) AS visible_vectors,
            (SELECT COUNT(*) FROM rag_chunk_embeddings) AS source_vectors
        FROM dual"""
    )
    return {
        "visibility": visibility,
        "index_counts": index_counts,
        "requested_accuracy": resolve_vector_index_adapter(oracle._settings).target_accuracy,
        "diagnostic_top_k": initial_top_k,
        "widened_top_k": 10,
        "widened_count": len(widened[0]),
        "accuracy_100_status": getattr(exact[0], "status", "completed"),
        "accuracy_100_count": len(exact[0]),
        "accuracy_100_failure": type(failure).__name__ if failure else None,
    }


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize("ratio", [(10, 1), (2, 3)])
async def test_native_main_search_uses_original_vector_and_expanded_text(
    ratio: tuple[float, float], monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    from types import SimpleNamespace

    settings = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": "oracle_hybrid_index",
            "rag_rrf_method_ratio": ratio,
            # 原生索引の 1 回の UNION の契約を確かめる(範囲の行を距離順に読む経路は下のテスト)。
            "rag_native_vector_exact_max_chunks": 0,
        }
    )
    oracle = OracleClient(settings)
    kb = await oracle.create_knowledge_base(name=f"合成経路KB {uuid4().hex[:8]}")
    text = "syntheticoriginal syntheticsemantic syntheticterm"
    await _indexed_document(
        oracle,
        file_name="synthetic-routing.txt",
        chunks=[
            Chunk(
                text=text,
                index=0,
                start_offset=0,
                end_offset=len(text),
                metadata={"page_number": 1},
            )
        ],
        knowledge_base_ids=[kb.id],
    )
    calls = []
    fetch = oracle._fetch_all

    async def record(
        statement: str, binds: Mapping[str, object] | None = None
    ) -> list[dict[str, object]]:
        if "DBMS_HYBRID_VECTOR.SEARCH" in statement:
            calls.append(json.loads(str((binds or {})["native_spec"])))
        return await fetch(statement, binds)

    monkeypatch.setattr(oracle, "_fetch_all", record)
    embedded = []

    class Embedding:
        async def embed(self, texts: list[str], **kwargs: Any) -> list[list[float]]:
            embedded.extend(texts)
            return [[0.1] * 1536 for _ in texts]

    state = _SearchState()
    engine = AnswerEngine(settings, oracle=oracle, genai=cast(Any, Embedding()))
    result = await engine._search(
        SearchRequest(query="syntheticoriginal", filters={"knowledge_base_id": kb.id}),
        state,
        retrieval_queries=["syntheticoriginal"],
        text_queries={"syntheticoriginal": "syntheticoriginal syntheticterm"},
        expand_references=False,
        settings=SimpleNamespace(
            retrieval_query_sources={
                "syntheticoriginal": ("原質問",),
                "syntheticoriginal syntheticterm": ("原質問 + 用語・同義語",),
            },
            retrieval_query_keywords={"syntheticoriginal syntheticterm": ("syntheticterm",)},
        ),
    )
    assert result.child_chunks
    # 主検索は 1 回(#5159): embedding は原質問だけ。1 回の UNION の vector は原質問、
    # 全文は語を足した文。
    assert embedded == ["syntheticoriginal"]
    assert [c["search_fusion"] for c in calls] == ["UNION"]
    (call,) = calls
    assert call["search_scorer"] == "WRRF"
    assert call["vector"]["score_weight"] == ratio[0]
    assert call["text"]["score_weight"] == ratio[1]
    assert call["vector"]["search_vector"] == pytest.approx([0.1] * 1536)
    assert "syntheticterm" in call["text"]["contains"]
    assert "syntheticoriginal" in call["text"]["contains"]
    fusion = state.retrieval_stages[-1]["rrf"]
    assert [r["status"] for r in fusion["lists"]] == ["completed"]
    assert fusion["lists"][0]["score_source"] == "oracle_wrrf"
    assert fusion["lists"][0]["text_query"] == "syntheticoriginal syntheticterm"
    assert fusion["lists"][0]["sources"] == ["原質問 + 用語・同義語"]
    for chunk in state.chunks.values():
        if "native_wrrf_score" in chunk.metadata:
            assert chunk.metadata["native_rrf_contribution"] == pytest.approx(
                float(str(chunk.metadata["native_wrrf_score"])) / 6100
            )


@pytest.mark.usefixtures("oracle_db")
async def test_large_native_scope_is_compressed_without_losing_page_or_acl(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "rag_hybrid_search_backend", "oracle_hybrid_index")
    oracle = OracleClient(settings)
    token = uuid4().hex[:10]
    kb = await oracle.create_knowledge_base(name=f"合成大規模KB {token}")
    profile = await oracle.create_search_answer_profile(
        name=f"合成大規模profile {token}",
        config=SearchAnswerProfileConfig(knowledge_base_ids=[kb.id]),
    )
    chunks = [
        Chunk(
            text=f"syntheticneedle {token} item {i}",
            index=i,
            start_offset=0,
            end_offset=20,
            metadata={"page_number": 1 if i < 4 else 2},
        )
        for i in range(400)
    ]
    doc = await _indexed_document(
        oracle, file_name=f"synthetic-{token}.txt", chunks=chunks, knowledge_base_ids=[kb.id]
    )
    request, effective, _, _ = await _resolve_query_context(
        SearchRequest(query="syntheticneedle", search_answer_profile_id=profile.id), settings
    )
    filters = {"knowledge_base_id": kb.id, "document_id": doc}
    full = await oracle.search_many(
        [("syntheticneedle", [0.1] * 1536, SearchMode.HYBRID)], 10, filters
    )
    assert full[0] and getattr(full[0], "status", "") == "completed"
    assert all(hit.metadata["document_id"] == doc for hit in full[0])
    page = await oracle.search_many(
        [("syntheticneedle", [0.1] * 1536, SearchMode.HYBRID)],
        10,
        {**filters, "page_number_min": "1", "page_number_max": "1"},
    )
    assert len(page[0]) == 4 and all(hit.metadata["page_number"] == 1 for hit in page[0])
    long_page = await oracle.search_many(
        [("syntheticneedle", [0.1] * 1536, SearchMode.HYBRID)],
        10,
        {**filters, "page_number_min": "2", "page_number_max": "2"},
    )
    assert long_page[0] and all(hit.metadata["page_number"] == 2 for hit in long_page[0])
    engine = AnswerEngine(effective, oracle=oracle, genai=_Embedding())  # type: ignore[arg-type]
    result = await engine._search(
        request, _SearchState(), retrieval_queries=["syntheticneedle"], expand_references=False
    )
    assert result.child_chunks and all(
        hit.metadata["document_id"] == doc for hit in result.child_chunks
    )


def _axis_vector(primary: int, secondary: int, weight: float) -> list[float]:
    """合成の単位ベクトル。``primary`` の軸の近くに置き、``secondary`` の軸へ少しずらす。"""
    vector = [0.0] * 1536
    vector[primary] = 1.0
    vector[secondary] = weight
    norm = (1 + weight * weight) ** 0.5
    return [value / norm for value in vector]


def _cosine(left: list[float], right: list[float]) -> float:
    return sum(a * b for a, b in zip(left, right, strict=True))


@pytest.mark.usefixtures("oracle_db")
async def test_native_vector_returns_scope_rows_for_a_far_question_and_after_replacement() -> None:
    """問いに近い行が範囲の外にだけあり、再取込で削除の残骸があっても、範囲の上位 k 件を返す。

    #4134(問いに近い centroid に範囲の行が無い)と #4097(削除の残骸が上位 k 件の枠を使う)。
    """
    from app.clients.oracle import NativeSearchRows
    from app.schemas.extraction import StructuredExtraction

    settings = get_settings().model_copy(
        update={"rag_hybrid_search_backend": "oracle_hybrid_index"}
    )
    oracle = OracleClient(settings)
    token = uuid4().hex[:10]
    scoped_kb = await oracle.create_knowledge_base(name=f"合成の範囲KB {token}")
    outside_kb = await oracle.create_knowledge_base(name=f"合成の範囲外KB {token}")

    def chunks(label: str, count: int) -> list[Chunk]:
        return [
            Chunk(
                text=f"synthetic{token} {label} item {index}",
                index=index,
                start_offset=0,
                end_offset=30,
                metadata={"page_number": 1},
            )
            for index in range(count)
        ]

    scoped_vectors = [_axis_vector(0, 10 + index, 0.02 * (index + 1)) for index in range(12)]
    scoped_chunks = chunks("scoped", len(scoped_vectors))
    document = await _indexed_document(
        oracle,
        file_name=f"synthetic-scoped-{token}.txt",
        chunks=scoped_chunks,
        knowledge_base_ids=[scoped_kb.id],
        embeddings=scoped_vectors,
    )
    outside_document = await _indexed_document(
        oracle,
        file_name=f"synthetic-outside-{token}.txt",
        chunks=chunks("outside", 60),
        knowledge_base_ids=[outside_kb.id],
        embeddings=[_axis_vector(1, 100 + index, 0.01) for index in range(60)],
    )
    # 範囲の外の行にとても近く、範囲の行には類似度の下限を超える程度に近い問い。
    question = _axis_vector(1, 0, 0.3)
    truth = sorted(
        range(len(scoped_vectors)), key=lambda index: -_cosine(question, scoped_vectors[index])
    )[:5]
    filters = {"knowledge_base_id": scoped_kb.id}

    async def check_scope() -> None:
        rows = await oracle._native_rows("vector", "", question, top_k=5, filters=filters)
        assert isinstance(rows, NativeSearchRows)
        assert rows.vector_retrieval["method"] == "exact_scope"
        assert rows.vector_retrieval["scope_vector_chunks"] == len(scoped_vectors)
        assert rows.vector_retrieval["shortage"] is False
        assert [int(str(row["chunk_index"])) for row in rows] == truth
        assert {row["document_id"] for row in rows} == {document}
        assert [row["native_vector_rank"] for row in rows] == [1, 2, 3, 4, 5]
        hybrid = await oracle._native_rows(
            "hybrid", f"synthetic{token}", question, top_k=5, filters=filters
        )
        assert isinstance(hybrid, NativeSearchRows)
        assert {row["document_id"] for row in hybrid} == {document}
        assert sum(bool(row.get("native_effective_vector_rank")) for row in hybrid) == 5
        assert any(row.get("native_effective_text_rank") for row in hybrid)

    await check_scope()
    chunk_sets = await oracle._fetch_all(
        "SELECT DISTINCT chunk_set_id FROM rag_chunks WHERE document_id = :document_id",
        {"document_id": document},
    )
    for _generation in range(3):
        await oracle.save_index(
            document,
            StructuredExtraction(raw_text="本文", confidence=0.9),
            scoped_chunks,
            scoped_vectors,
            chunk_set_id=str(chunk_sets[0]["chunk_set_id"]),
        )
        await check_scope()
    unscoped = await oracle._native_rows(
        "vector", "", question, top_k=5, filters={"knowledge_base_id": outside_kb.id}
    )
    assert {row["document_id"] for row in unscoped} == {outside_document}


@pytest.mark.usefixtures("oracle_db")
async def test_native_index_shortage_after_replacement_is_filled_by_one_wider_read() -> None:
    """再取込の削除の残骸で原生索引の結果が k 件を下回っても、候補を広げた読み直しで範囲の
    k 件を返す(#4097)。

    距離順に読む上限を 0 にして原生索引で読む。同じ chunk set を置き換えると、空いた ROWID を
    新しい行が使い、古い ``$VR`` の行が上位 k 件の枠を使ってから外で除かれる。
    """
    from app.clients.oracle import NativeSearchRows
    from app.schemas.extraction import StructuredExtraction

    base = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": "oracle_hybrid_index",
            "rag_native_vector_exact_max_chunks": 0,
        }
    )
    plain = OracleClient(
        base.model_copy(update={"rag_native_vector_shortage_oversample_factor": 1})
    )
    widened = OracleClient(
        base.model_copy(update={"rag_native_vector_shortage_oversample_factor": 20})
    )
    token = uuid4().hex[:10]
    kb = await plain.create_knowledge_base(name=f"合成の再取込KB {token}")
    vectors = [_axis_vector(0, 10 + index, 0.02 * (index + 1)) for index in range(4)]
    chunks = [
        Chunk(
            text=f"synthetic{token} replaced item {index}",
            index=index,
            start_offset=0,
            end_offset=30,
            metadata={"page_number": 1},
        )
        for index in range(len(vectors))
    ]
    document = await _indexed_document(
        plain,
        file_name=f"synthetic-replaced-{token}.txt",
        chunks=chunks,
        knowledge_base_ids=[kb.id],
        embeddings=vectors,
    )
    chunk_sets = await plain._fetch_all(
        "SELECT DISTINCT chunk_set_id FROM rag_chunks WHERE document_id = :document_id",
        {"document_id": document},
    )
    question = _axis_vector(0, 1, 0.1)
    filters = {"knowledge_base_id": kb.id}
    k = len(vectors)
    reproduced = False
    for _generation in range(20):
        await plain.save_index(
            document,
            StructuredExtraction(raw_text="本文", confidence=0.9),
            chunks,
            vectors,
            chunk_set_id=str(chunk_sets[0]["chunk_set_id"]),
        )
        first = await plain._native_rows("vector", "", question, top_k=k, filters=filters)
        rows = await widened._native_rows("vector", "", question, top_k=k, filters=filters)
        assert isinstance(first, NativeSearchRows) and isinstance(rows, NativeSearchRows)
        assert first.vector_retrieval["method"] == "native_index"
        assert rows.vector_retrieval["shortage"] is False, rows.vector_retrieval
        assert rows.vector_retrieval["returned"] == k
        assert sorted(int(str(row["chunk_index"])) for row in rows) == list(range(k))
        assert {row["document_id"] for row in rows} == {document}
        if first.vector_retrieval["shortage"]:
            assert rows.vector_retrieval["method"] == "native_index_retry"
            assert int(str(rows.vector_retrieval["first_returned"])) < k
            reproduced = True
            break
        assert rows.vector_retrieval["method"] == "native_index"
    # 読み直しの経路を通ったことを確かめる(不足が再現しなければ、このテストは何も守らない)。
    assert reproduced, "置き換えを重ねても原生索引の不足が再現しませんでした。"


@pytest.mark.usefixtures("oracle_db")
async def test_native_vector_exact_read_keeps_page_limited_scope() -> None:
    """ページで絞った範囲(chunk set の一部)でも、距離順の結果に範囲の外の行が入らない。"""
    from app.clients.oracle import NativeSearchRows

    settings = get_settings().model_copy(
        update={"rag_hybrid_search_backend": "oracle_hybrid_index"}
    )
    oracle = OracleClient(settings)
    token = uuid4().hex[:10]
    vectors = [_axis_vector(0, 10 + index, 0.05 * (index + 1)) for index in range(8)]
    document = await _indexed_document(
        oracle,
        file_name=f"synthetic-page-{token}.txt",
        chunks=[
            Chunk(
                text=f"synthetic{token} item {index}",
                index=index,
                start_offset=0,
                end_offset=30,
                metadata={"page_number": 1 if index < 3 else 2},
            )
            for index in range(len(vectors))
        ],
        embeddings=vectors,
    )
    rows = await oracle._native_rows(
        "vector",
        "",
        _axis_vector(0, 1, 0.1),
        top_k=8,
        filters={"document_id": document, "page_number_min": "1", "page_number_max": "1"},
    )
    assert isinstance(rows, NativeSearchRows)
    assert rows.vector_retrieval["method"] == "exact_scope"
    assert rows.vector_retrieval["expected"] == 3
    assert sorted(int(str(row["chunk_index"])) for row in rows) == [0, 1, 2]


@pytest.mark.usefixtures("oracle_db")
async def test_long_native_scope_searches_every_branch_and_stays_inside_the_scope() -> None:
    """範囲の条件が SEARCH の上限を超えても検索でき、範囲の外の行を返さない(#4149)。

    実際に 1,000 集合を作らず、範囲に存在しない飛び飛びの識別子を足して条件だけを長くする。
    """
    from rag_engine.adapters.oracle.native_hybrid import (
        NATIVE_FILTER_MAX_BYTES,
        native_filter_batches,
        native_search_request,
        render_native_filter,
    )

    from app.clients.oracle import NativeSearchRows, _NativeScope

    settings = get_settings().model_copy(
        update={"rag_hybrid_search_backend": "oracle_hybrid_index", "rag_min_similarity": 0.0}
    )
    token = uuid4().hex[:10]
    word = f"synthetic{token}"
    oracle = OracleClient(settings)

    async def document(label: str, primary: int) -> str:
        return await _indexed_document(
            oracle,
            file_name=f"synthetic-{label}-{token}.txt",
            chunks=[
                Chunk(
                    text=f"{word} {label} item {index}",
                    index=index,
                    start_offset=0,
                    end_offset=30,
                    metadata={"page_number": 1},
                )
                for index in range(3)
            ],
            embeddings=[_axis_vector(primary, 10 + index, 0.02) for index in range(3)],
        )

    by_scope = await document("byscope", 0)
    by_id = await document("byid", 0)
    outside = await document("outside", 0)
    scoped = await oracle._fetch_all(
        "SELECT MAX(native_scope_id) AS scope_id FROM rag_chunks WHERE document_id = :document_id",
        {"document_id": by_scope},
    )
    listed = await oracle._fetch_all(
        "SELECT chunk_id FROM rag_chunks WHERE document_id = :document_id",
        {"document_id": by_id},
    )
    filler = [2_000_000_000 + index * 2 for index in range(1000)]
    scope = _NativeScope(
        allowed_ids=[str(row["chunk_id"]) for row in listed],
        complete_scopes=[int(str(scoped[0]["scope_id"])), *filler],
        scope_ranges=[],
        vector_chunks=6,
    )
    batches = native_filter_batches(
        allowed_ids=scope.allowed_ids, allowed_scopes=scope.complete_scopes
    )
    assert len(batches) > 1

    # 長さの判定の形は、Oracle が展開する条件と同じであること。
    spec = native_search_request(
        query=word,
        vector=[0.1] * 1536,
        channel="keyword",
        allowed_ids=batches[0].allowed_ids,
        allowed_scopes=batches[0].allowed_scopes,
    )
    expanded = await oracle._fetch_all(
        "SELECT DBMS_HYBRID_VECTOR.GET_SQL(JSON(:native_spec)) AS statement FROM dual",
        {"native_spec": json.dumps(spec, ensure_ascii=False)},
    )
    rendered = render_native_filter(spec["filter_by"])
    assert rendered in str(expanded[0]["statement"])
    assert len(rendered.encode("utf-8")) <= NATIVE_FILTER_MAX_BYTES

    question = _axis_vector(0, 1, 0.1)
    exact_oracle = oracle
    index_oracle = OracleClient(
        settings.model_copy(update={"rag_native_vector_exact_max_chunks": 0})
    )
    for client, channel in (
        (exact_oracle, "keyword"),
        (exact_oracle, "hybrid"),
        (index_oracle, "vector"),
        (index_oracle, "hybrid"),
    ):
        rows = await client._native_rows(
            channel, word, question, top_k=6, filters={}, native_scope=scope
        )
        assert isinstance(rows, NativeSearchRows)
        assert rows.filter_batches == len(batches), channel
        documents = {str(row["document_id"]) for row in rows}
        assert outside not in documents, channel
        if channel == "vector":
            # 原生索引の近似の読み方は件数を保証しない(#4134)。範囲の外を返さないことを確かめる。
            assert rows and documents <= {by_scope, by_id}
        else:
            assert documents == {by_scope, by_id}, channel
            assert len(rows) == 6, channel
            assert all(row["native_text_rank"] for row in rows), channel


@pytest.mark.usefixtures("oracle_db")
async def test_hybrid_payload_ignores_scope_updates_but_tracks_text_and_embedding() -> None:
    """専用の合成表で同期対象の列と、既存triggerの更新を確認する。"""
    import json

    from app.clients.native_hybrid_schema import native_hybrid_sync_columns_migration_sql

    client = OracleClient()

    async def execute(sql: str, binds: dict[str, Any]) -> None:
        def operation(connection: Any) -> None:
            with connection.cursor() as cursor:
                cursor.execute(sql, binds)

        await client._run_transaction(operation)

    table = f"RAG_TEST_SYNC_{uuid4().hex[:10].upper()}"
    trigger = f"{table}_TRG"
    setup = (
        native_hybrid_sync_columns_migration_sql()
        .replace("RAG_CHUNKS_HYBRID_SYNC", trigger)
        .replace("table_name = 'RAG_CHUNKS'", f"table_name = '{table}'")
        .replace("rag_chunks", table)
        .rstrip("/\n ")
    )
    await execute(
        f"CREATE TABLE {table} (id NUMBER, search_text CLOB, embedding VECTOR(3, FLOAT32), "
        "native_scope_id NUMBER, hybrid_payload JSON)",
        {},
    )
    try:
        await execute(setup, {})
        await execute(setup, {})
        await execute(
            f"INSERT INTO {table} (id,search_text,embedding) "
            "VALUES (1,'synthetic-before',TO_VECTOR('[1,0,0]'))",
            {},
        )

        async def payload() -> dict[str, Any]:
            rows = await client._fetch_all(
                f"SELECT JSON_SERIALIZE(hybrid_payload RETURNING VARCHAR2(4000)) AS payload "
                f"FROM {table} WHERE id=1",
                {},
            )
            return cast(dict[str, Any], json.loads(str(rows[0]["payload"])))

        assert (await payload())["text"] == "synthetic-before"
        # 派生JSONの再代入を検知するため、独立した合成表だけへ印を置く。
        await execute(f"ALTER TRIGGER {trigger} DISABLE", {})
        await execute(
            f"UPDATE {table} SET hybrid_payload=JSON('{{\"sentinel\":true}}') WHERE id=1", {}
        )
        await execute(f"ALTER TRIGGER {trigger} ENABLE", {})
        await execute(f"UPDATE {table} SET native_scope_id=7 WHERE id=1", {})
        assert await payload() == {"sentinel": True}
        await execute(f"UPDATE {table} SET search_text='synthetic-after' WHERE id=1", {})
        assert (await payload())["text"] == "synthetic-after"
        await execute(f"UPDATE {table} SET embedding=TO_VECTOR('[0,1,0]') WHERE id=1", {})
        assert (await payload())["embedding"] == [0, 1, 0]
    finally:
        await execute(f"DROP TABLE {table} PURGE", {})


@pytest.mark.usefixtures("oracle_db")
async def test_save_index_allocates_native_scope_without_precreated_chunk_set() -> None:
    """取込と同じ保存順で、新しい親集合と数値範囲を原子的に作る。"""
    from app.schemas.extraction import StructuredExtraction

    oracle = OracleClient()
    doc = await oracle.create_document(
        file_name="synthetic-new-scope.txt",
        object_storage_path="local://synthetic-new-scope.txt",
        content_type="text/plain",
    )
    scope = f"cs_new_{uuid4().hex[:16]}"
    await oracle.save_index(
        doc.id,
        StructuredExtraction(raw_text="syntheticneedle", confidence=1),
        [Chunk(index=0, text="syntheticneedle", start_offset=0, end_offset=15)],
        [[0.1] * 1536],
        chunk_set_id=scope,
    )
    rows = await oracle._fetch_all(
        "SELECT c.native_scope_id, s.native_scope_id AS mapped_scope FROM rag_chunks c "
        "JOIN rag_native_search_scopes s ON s.chunk_set_id=c.chunk_set_id "
        "WHERE c.chunk_set_id=:id",
        {"id": scope},
    )
    assert len(rows) == 1
    assert rows[0]["native_scope_id"] == rows[0]["mapped_scope"]
    assert int(str(rows[0]["native_scope_id"])) > 0


@pytest.mark.usefixtures("oracle_db")
async def test_native_cosine_threshold_preserves_independent_text_and_actual_rrf() -> None:
    """実SEARCHの既定順位とCOSINEを分け、片経路の寄与と除外を検証する。"""
    from array import array

    from app.clients.oracle import OracleConnectionProtocol, _execute

    class RecordingOracle(OracleClient):
        search_calls = 0

        async def _fetch_all(
            self, sql: str, binds: Mapping[str, object] | None = None
        ) -> list[dict[str, object]]:
            if "DBMS_HYBRID_VECTOR.SEARCH" in sql:
                self.search_calls += 1
            return await super()._fetch_all(sql, binds)

    settings = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": "oracle_hybrid_index",
            "rag_min_similarity": 0.3,
            "rag_rrf_method_ratio": (10.0, 1.0),
            "rag_rrf_k": 60,
            "rag_vector_index_profile": "balanced",
            "oracle_vector_target_accuracy": 100,
        }
    )
    oracle = RecordingOracle(settings)
    token = f"syntheticthreshold{uuid4().hex}"
    texts = ["syntheticvectoronly", f"{token} text", f"{token} null", "syntheticexcluded"]
    document_id = await _indexed_document(
        oracle,
        file_name=f"synthetic-threshold-{uuid4().hex}.txt",
        chunks=[
            Chunk(text=text, index=i, start_offset=0, end_offset=len(text))
            for i, text in enumerate(texts)
        ],
    )
    query_vector = [1.0] + [0.0] * 1535
    vectors = [query_vector, [0.0, 1.0] + [0.0] * 1534, None, [-1.0] + [0.0] * 1535]

    def update_vectors(connection: OracleConnectionProtocol) -> None:
        for index, vector in enumerate(vectors):
            binds: dict[str, object] = {"document_id": document_id, "chunk_index": index}
            chunk = (
                "SELECT chunk_id FROM rag_chunks "
                "WHERE document_id=:document_id AND chunk_index=:chunk_index"
            )
            # 埋め込みは別表(#5241)。別表の trigger が原生索引の JSON を作り直す。別表の行を
            # 直接消すときは、取込の初期化と同じく JSON を本文だけにする。
            if vector is None:
                _execute(
                    connection,
                    f"DELETE FROM rag_chunk_embeddings WHERE chunk_id IN ({chunk})",
                    binds,
                )
                _execute(
                    connection,
                    "UPDATE rag_chunks c SET c.hybrid_payload = "
                    f"{hybrid_payload_sql('c.search_text', 'NULL')} "
                    "WHERE c.document_id=:document_id AND c.chunk_index=:chunk_index",
                    binds,
                )
                continue
            _execute(
                connection,
                f"MERGE INTO rag_chunk_embeddings e USING ({chunk}) s "
                "ON (e.chunk_id = s.chunk_id) "
                "WHEN MATCHED THEN UPDATE SET e.embedding = :embedding "
                "WHEN NOT MATCHED THEN INSERT (chunk_id, embedding) "
                "VALUES (s.chunk_id, :embedding)",
                {**binds, "embedding": array("f", vector)},
            )

    await oracle._run_transaction(update_vectors)
    rankings = await oracle.search_many(
        [(token, query_vector, SearchMode.HYBRID)], 10, {"document_id": document_id}
    )
    assert oracle.search_calls == 1
    hits = rankings[0]
    assert getattr(hits, "status", "completed") == "completed"
    assert {hit.text for hit in hits} == set(texts[:3])
    for hit in hits:
        metadata = hit.metadata
        vector_part = float(str(metadata["vector_contribution"]))
        text_part = float(str(metadata["keyword_contribution"]))
        assert metadata["native_rrf_contribution"] == pytest.approx(vector_part + text_part)
        if hit.text == texts[0]:
            assert metadata["cosine_similarity"] == pytest.approx(1.0)
            assert vector_part == pytest.approx(
                10 / 11 / (60 + int(str(metadata["native_original_vector_rank"])))
            )
            assert text_part == 0
            assert "keyword_rank" not in metadata
        else:
            assert vector_part == 0
            assert "vector_rank" not in metadata
            assert text_part == pytest.approx(
                1 / 11 / (60 + int(str(metadata["native_original_text_rank"])))
            )
    null_hit = next(hit for hit in hits if hit.text == texts[2])
    assert null_hit.metadata["cosine_similarity"] is None


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize("backend", ["oracle_hybrid_index", "oracle_separate_sql"])
@pytest.mark.parametrize("mode", [SearchMode.VECTOR, SearchMode.KEYWORD, SearchMode.HYBRID])
async def test_zero_candidate_limit_keeps_all_scoped_rows(backend: str, mode: SearchMode) -> None:
    token = uuid4().hex[:10]
    word = f"synthetic{token}"
    settings = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": backend,
            "rag_min_similarity": 0.0,
            "rag_native_vector_exact_max_chunks": 1,
        }
    )
    oracle = OracleClient(settings)
    document_id = await _indexed_document(
        oracle,
        file_name=f"synthetic-unlimited-{token}.txt",
        chunks=[
            Chunk(
                text=f"{word} item {i}",
                index=i,
                start_offset=0,
                end_offset=30,
                metadata={"page_number": i + 1},
            )
            for i in range(3)
        ],
    )
    results = await oracle.search_many(
        [(word, [0.1] * 1536, mode)], 0, {"document_id": document_id}
    )
    hits = results[0]
    if failure := getattr(hits, "failure", None):
        raise AssertionError("検索の実行に失敗しました") from failure
    assert len(hits) == 3
    assert {hit.document_id for hit in hits} == {document_id}


@pytest.mark.usefixtures("oracle_db")
async def test_separate_sql_matches_native_tied_text_ranks_and_fusion() -> None:
    """同じ全文同点候補を実 Oracle で読み、既定 native 経路と融合順位を照合する。"""
    settings = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": "oracle_hybrid_index",
            "rag_native_vector_exact_max_chunks": 50000,
            "rag_rrf_method_ratio": (1.0, 1.0),
        }
    )
    native = OracleClient(settings)
    texts = [f"syntheticrankparity {suffix}" for suffix in ("alpha", "bravo", "delta")]
    document_id = await _indexed_document(
        native,
        file_name=f"synthetic-ranks-{uuid4().hex}.txt",
        chunks=[
            Chunk(text=text, index=i, start_offset=0, end_offset=len(text), metadata={})
            for i, text in enumerate(texts)
        ],
    )
    separate = OracleClient(
        settings.model_copy(update={"rag_hybrid_search_backend": "oracle_separate_sql"})
    )
    filters = {"document_id": document_id}
    native_text = await native.keyword_search("syntheticrankparity", 3, filters)
    separate_text = await separate.keyword_search("syntheticrankparity", 3, filters)
    assert len(native_text) == len(separate_text) == 3
    assert [h.metadata["keyword_rank"] for h in native_text] == [1, 1, 1]
    assert {h.chunk_id: h.metadata["keyword_rank"] for h in separate_text} == {
        h.chunk_id: h.metadata["keyword_rank"] for h in native_text
    }
    native_hits = await native.hybrid_search(
        "syntheticrankparity", [0.1] * 1536, 3, filters=filters
    )
    if failure := getattr(native_hits, "failure", None):
        raise failure
    separate_hits = await separate.hybrid_search(
        "syntheticrankparity", [0.1] * 1536, 3, filters=filters
    )
    assert len(native_hits) == len(separate_hits) == 3
    assert [h.chunk_id for h in separate_hits] == [h.chunk_id for h in native_hits]
    assert [h.score for h in separate_hits] == pytest.approx(
        [h.score for h in native_hits], abs=1e-6
    )


@pytest.mark.usefixtures("oracle_db")
async def test_separate_text_scores_match_direct_contains_across_query_shapes() -> None:
    """本文の別読取り・件数の制限で Oracle Text の元の分数と順位を変えない(#4946)。"""
    oracle = OracleClient(
        get_settings().model_copy(update={"rag_hybrid_search_backend": "oracle_separate_sql"})
    )
    texts = [
        "syntheticfirst syntheticsecond itema",
        "syntheticsecond syntheticthird itemb",
        "syntheticthird syntheticthird syntheticthird itemc",
        "syntheticfirst syntheticthird syntheticfourth itemd",
        "syntheticsecond syntheticfourth iteme",
        "syntheticfirst syntheticfirst itemf",
        "syntheticfourth itemg",
        "syntheticfirst syntheticsecond syntheticthird syntheticfourth itemh",
    ]
    document_id = await _indexed_document(
        oracle,
        file_name=f"synthetic-score-boundary-{uuid4().hex}.txt",
        chunks=[
            Chunk(
                text=text,
                index=i,
                start_offset=0,
                end_offset=len(text),
                metadata={"content_kind": "record"},
            )
            for i, text in enumerate(texts)
        ],
    )
    for expression in (
        "{syntheticfirst} ACCUM {syntheticsecond} ACCUM "
        "{syntheticthird} ACCUM {syntheticfourth}*0.5",
        "{syntheticthird} ACCUM {syntheticsecond} ACCUM {syntheticfirst}*0.5",
    ):
        # 正解は 1 行ずつの SCORE(#5029。複数行の CONTAINS の SQL は、計画により SCORE が行と
        # 対応しない値を返すことがあり、比べる側の正解に使えない)。
        chunk_rows = await oracle._fetch_all(
            "SELECT chunk_id, chunk_index FROM rag_chunks WHERE document_id = :document_id",
            {"document_id": document_id},
        )
        scored: list[tuple[float, int, object]] = []
        for chunk in chunk_rows:
            score = await oracle._fetch_all(
                """SELECT SCORE(1) / 100 AS score FROM rag_chunks
                   WHERE chunk_id = :chunk_id AND CONTAINS(search_text, :query, 1) > 0""",
                {"chunk_id": chunk["chunk_id"], "query": expression},
            )
            if score:
                scored.append(
                    (
                        float(str(score[0]["score"])),
                        int(str(chunk["chunk_index"])),
                        chunk["chunk_id"],
                    )
                )
        scored.sort(key=lambda row: (-row[0], row[1]))
        direct = [{"chunk_id": chunk_id, "score": value} for value, _index, chunk_id in scored]
        assert direct
        for filters in (
            {"document_id": document_id},
            {"document_id": document_id, "content_kind": "record"},
        ):
            for limit in (0, 3, 10):
                actual = await oracle._keyword_rows(expression, top_k=limit, filters=filters)
                expected = direct[: limit or None]
                assert [row["chunk_id"] for row in actual] == [row["chunk_id"] for row in expected]
                assert [row["score"] for row in actual] == pytest.approx(
                    [row["score"] for row in expected]
                )
                expected_ranks = [
                    next(i for i, hit in enumerate(direct, 1) if hit["score"] == row["score"])
                    for row in expected
                ]
                assert [row["keyword_rank"] for row in actual] == expected_ranks
                assert all(row["chunk_text"] in texts for row in actual)


@pytest.mark.usefixtures("oracle_db")
async def test_hybrid_backends_keep_full_union_before_final_selection() -> None:
    """各経路2件の合併が3件になる場合も、両backendの全候補が一致する(#4956)。"""
    word = f"syntheticunion{uuid4().hex[:10]}"
    settings = get_settings().model_copy(
        update={
            "rag_hybrid_search_backend": "oracle_hybrid_index",
            "rag_native_vector_exact_max_chunks": 50000,
            "rag_min_similarity": 0.2,
            "rag_rrf_method_ratio": (1.0, 1.0),
            "oracle_vector_target_accuracy": 100,
        }
    )
    native = OracleClient(settings)
    texts = [word, "syntheticvectorfirst", "syntheticvectorsecond"]
    document_id = await _indexed_document(
        native,
        file_name=f"synthetic-union-{uuid4().hex}.txt",
        chunks=[
            Chunk(text=text, index=i, start_offset=0, end_offset=len(text), metadata={})
            for i, text in enumerate(texts)
        ],
        embeddings=[_axis_vector(1, 2, 0), _axis_vector(0, 2, 0), _axis_vector(0, 2, 0.1)],
    )
    separate = OracleClient(
        settings.model_copy(update={"rag_hybrid_search_backend": "oracle_separate_sql"})
    )
    vector = _axis_vector(0, 2, 0)
    filters = {"document_id": document_id}
    native_hits = await native.hybrid_search(word, vector, 2, filters=filters)
    separate_hits = await separate.hybrid_search(word, vector, 2, filters=filters)
    assert len(native_hits) == len(separate_hits) == 3
    assert [hit.chunk_id for hit in separate_hits] == [hit.chunk_id for hit in native_hits]
    assert [hit.score for hit in separate_hits] == pytest.approx([hit.score for hit in native_hits])
    assert [
        (hit.metadata.get("vector_rank"), hit.metadata.get("keyword_rank")) for hit in separate_hits
    ] == [
        (hit.metadata.get("vector_rank"), hit.metadata.get("keyword_rank")) for hit in native_hits
    ]
