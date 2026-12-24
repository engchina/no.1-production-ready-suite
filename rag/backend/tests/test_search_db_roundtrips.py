"""回答の検索の DB の往復を減らしても、検索の結果が変わらないこと(#1490・#1498)。

- 読み取りの計測(SQL の回数・行数・LOB の読み取り)と、LOB を値で受け取る範囲・1 回の往復の行数。
- 前後の文脈(同じ chunk group の sibling)を起点をまとめた SQL で読む(起点の順・起点ごとの並び。
  本文は sibling の chunk ごとに 1 回)。
- 検索文をまとめた検索(``search_many``)の結果が、検索文ごとの ``hybrid_search`` と同じ。
- 1 回の回答の中で同じ検索文の結果を使い回す(CRAG の 2 回目)。
- 接続 pool の min と、起動時に温める範囲。
"""

import asyncio
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from rag_engine.generation import step_details
from rag_engine.generation.answer_records import _stored_chunk_answer_record
from rag_engine.resources.tracing import bind_trace_observer
from rag_engine.retrieval.search_stages import (
    CONTEXT_SIBLINGS_STAGE,
    DERIVED_SOURCE_STAGE,
    ENTITY_EXPANSION_STAGE,
    IMAGE_EVIDENCE_STAGE,
    REFERENCE_EXPANSION_STAGE,
    TEXT_SEARCH_STAGE,
    VECTOR_SEARCH_STAGE,
)

import app.rag.answer_engine as answer_engine_module
import app.rag.pipeline as pipeline_module
from app.clients import oracle as oracle_module
from app.clients.oracle import OracleClient
from app.clients.oracle_read_stats import (
    current_db_call_stats,
    read_lobs_as_values,
    read_rows_per_round_trip,
    track_db_calls,
)
from app.config import Settings
from app.rag.answer_engine import AnswerEngine, _SearchState
from app.schemas.search import RetrievedChunk, SearchMode, SearchRequest
from tests.search_expansion_support import search_with_expansions


class _Lob:
    """python-oracledb の LOB のロケータの代役(``read()`` で本文を返す)。"""

    def __init__(self, value: str) -> None:
        self.value = value

    def read(self) -> str:
        return self.value


class _LobCursor:
    """``fetch_lobs`` を受ける cursor の代役。``fetch_lobs=False`` なら CLOB を str で返す。"""

    description = (("chunk_id",), ("chunk_text",))

    def __init__(self, calls: list[object]) -> None:
        self._calls = calls
        self._fetch_lobs: bool | None = None

    def execute(
        self,
        statement: str,
        parameters: Mapping[str, object] | None = None,
        *,
        fetch_lobs: bool | None = None,
    ) -> None:
        self._calls.append(fetch_lobs)
        self._fetch_lobs = fetch_lobs

    def fetchall(self) -> list[tuple[object, ...]]:
        texts = ["本文 1", "本文 2"]
        if self._fetch_lobs is False:
            return [("c1", texts[0]), ("c2", texts[1])]
        return [("c1", _Lob(texts[0])), ("c2", _Lob(texts[1]))]

    def close(self) -> None:
        pass


class _PlainCursor(_LobCursor):
    """``fetch_lobs`` を受けない cursor(テストの代役など)。"""

    def execute(  # type: ignore[override]
        self, statement: str, parameters: Mapping[str, object] | None = None
    ) -> None:
        self._calls.append("plain")


class _Connection:
    def __init__(self, cursor_type: type[_LobCursor]) -> None:
        self.calls: list[object] = []
        self._cursor_type = cursor_type

    def cursor(self) -> _LobCursor:
        return self._cursor_type(self.calls)


def test_fetch_all_reads_lobs_as_values_only_in_scope() -> None:
    connection = _Connection(_LobCursor)
    expected = [
        {"chunk_id": "c1", "chunk_text": "本文 1"},
        {"chunk_id": "c2", "chunk_text": "本文 2"},
    ]

    with track_db_calls() as outside:
        rows = oracle_module._fetch_all(connection, "SELECT chunk_id, chunk_text FROM t", {})  # type: ignore[arg-type]
    with track_db_calls() as inside, read_lobs_as_values():
        values = oracle_module._fetch_all(connection, "SELECT chunk_id, chunk_text FROM t", {})  # type: ignore[arg-type]

    # 値は従来(LOB を .read() した値)と同じ。
    assert rows == expected
    assert values == expected
    assert connection.calls == [None, False]
    assert outside.snapshot()["db_lob_read_count"] == 2
    assert outside.snapshot()["db_round_trip_count"] == 3
    assert inside.snapshot()["db_lob_read_count"] == 0
    assert inside.snapshot()["db_round_trip_count"] == 1
    assert inside.snapshot()["db_row_count"] == 2


def test_fetch_all_does_not_pass_fetch_lobs_to_cursor_without_parameter() -> None:
    connection = _Connection(_PlainCursor)

    with read_lobs_as_values():
        rows = oracle_module._fetch_all(connection, "SELECT chunk_id, chunk_text FROM t", {})  # type: ignore[arg-type]

    assert rows == [
        {"chunk_id": "c1", "chunk_text": "本文 1"},
        {"chunk_id": "c2", "chunk_text": "本文 2"},
    ]
    assert connection.calls == ["plain"]


async def test_track_db_calls_counts_threads_and_nested_scopes() -> None:
    def record() -> None:
        stats = current_db_call_stats()
        assert stats is not None
        stats.record_execute(rows=3, seconds=0.5)

    with track_db_calls() as outer:
        await asyncio.to_thread(record)
        with track_db_calls() as inner:
            await asyncio.gather(asyncio.to_thread(record), asyncio.to_thread(record))

    assert inner.snapshot()["db_execute_count"] == 2
    assert outer.snapshot()["db_execute_count"] == 3
    assert outer.snapshot()["db_row_count"] == 9
    assert outer.snapshot()["db_seconds"] == 1.5
    assert current_db_call_stats() is None


async def test_observe_stage_adds_db_metrics_to_span(monkeypatch: pytest.MonkeyPatch) -> None:
    spans: list[dict[str, Any]] = []
    monkeypatch.setattr(pipeline_module, "record_trace_span", lambda **kwargs: spans.append(kwargs))

    async def with_sql() -> str:
        stats = current_db_call_stats()
        assert stats is not None
        stats.record_execute(rows=4, seconds=0.25)
        stats.record_lob_read()
        return "ok"

    async def without_sql() -> str:
        return "ok"

    await pipeline_module._observe_stage("trace-1", "retrieval", with_sql())
    await pipeline_module._observe_stage("trace-1", "answer_guardrail", without_sql())

    assert spans[0]["attributes"] == {
        "db_execute_count": 1,
        "db_row_count": 4,
        "db_lob_read_count": 1,
        "db_round_trip_count": 2,
        "db_seconds": 0.25,
    }
    # SQL を実行しなかった工程には足さない。
    assert spans[1]["attributes"] == {}


def _anchor(chunk_id: str, *, index: int, chunk_set_id: str | None) -> RetrievedChunk:
    metadata: dict[str, Any] = {"chunk_index": index, "chunk_group_id": f"grp-{chunk_id}"}
    if chunk_set_id is not None:
        metadata["chunk_set_id"] = chunk_set_id
    return RetrievedChunk(
        document_id="doc-1", chunk_id=chunk_id, text=chunk_id, score=0.5, metadata=metadata
    )


def _sibling_row(sibling_id: str, *, anchor_positions: str | None = None) -> dict[str, Any]:
    row: dict[str, Any] = {
        "document_id": "doc-1",
        "chunk_id": sibling_id,
        "chunk_text": f"{sibling_id} の本文",
        "metadata_json": "{}",
        "chunk_index": 100 + int(sibling_id.rsplit("+", 1)[1]),
        "chunk_set_id": "set-a",
        "file_name": "a.pdf",
        "category_name": None,
        "superseded_by_document_id": None,
        "score": 0,
    }
    if anchor_positions is not None:
        row["anchor_positions"] = anchor_positions
    return row


async def test_context_group_siblings_batch_keeps_anchor_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """起点をまとめて 1 回の SQL で読み、返す順は起点の順・起点ごとの順位のまま(#1490)。

    行は sibling の chunk ごとに 1 行で、複数の起点の sibling になる chunk も 1 行(#1498)。
    """
    anchors = [_anchor(f"a{index}", index=100, chunk_set_id="set-a") for index in range(160)]
    client = OracleClient(settings=Settings.model_construct())
    statements: list[tuple[str, dict[str, object]]] = []

    async def fake_fetch_all(
        statement: str, binds: Mapping[str, object] | None = None
    ) -> list[dict[str, object]]:
        binds = dict(binds or {})
        statements.append((statement, binds))
        # 起点 n の sibling は「自分の +1」と、隣の起点と共有する「shared+(n // 2)」(順位 2)。
        positions: dict[str, list[str]] = {}
        for ordinal in range(oracle_module._CONTEXT_ANCHOR_BATCH_SIZE):
            anchor_id = binds[f"ca_chunk_{ordinal}"]
            if anchor_id is None:
                continue
            positions.setdefault(f"{anchor_id}+1", []).append(f"{ordinal}:1")
            positions.setdefault(f"shared+{ordinal // 2}", []).append(f"{ordinal}:2")
        rows = [
            _sibling_row(sibling, anchor_positions=",".join(items))
            for sibling, items in positions.items()
        ]
        # SQL の並びに頼らず、起点の位置と順位で組み立て直すこと。
        return list(reversed(rows))

    monkeypatch.setattr(client, "_fetch_all", fake_fetch_all)

    siblings = await client.context_group_siblings(anchors, max_chunks_per_group=2)

    # 160 件の起点は 150 件ずつ 2 回。
    assert len(statements) == 2
    assert all("anchor_positions" in statement for statement, _ in statements)
    expected: list[str] = []
    for position, anchor in enumerate(anchors):
        ordinal = position % oracle_module._CONTEXT_ANCHOR_BATCH_SIZE
        expected.extend([f"{anchor.chunk_id}+1", f"shared+{ordinal // 2}"])
    assert [chunk.chunk_id for chunk in siblings] == expected
    assert [chunk.metadata["context_anchor_chunk_id"] for chunk in siblings] == [
        anchor.chunk_id for anchor in anchors for _ in (1, 2)
    ]
    # 共有の sibling は、起点ごとに起点の印と距離を付けた別の chunk になる(本文は同じ行)。
    # 2 回目の SQL(a150〜)の起点の位置は 0 から数え直す。
    shared = [chunk for chunk in siblings if chunk.chunk_id == "shared+0"]
    assert [chunk.metadata["context_anchor_chunk_id"] for chunk in shared] == [
        "a0",
        "a1",
        "a150",
        "a151",
    ]
    assert {chunk.text for chunk in shared} == {"shared+0 の本文"}
    assert all(chunk.score == 0.5 for chunk in siblings)


async def test_context_group_siblings_rejects_an_anchor_without_chunk_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """chunk_set の印の無い起点は、別の版の chunk を混ぜて読まずに止める(#4194)。"""
    client = OracleClient(settings=Settings.model_construct())

    async def refuse_fetch(*_args: object, **_kwargs: object) -> list[dict[str, object]]:
        raise AssertionError("起点の版が決まらないまま SQL を実行した")

    monkeypatch.setattr(client, "_fetch_all", refuse_fetch)
    anchors = [
        _anchor("a", index=1, chunk_set_id="set-a"),
        _anchor("untagged", index=1, chunk_set_id=None),
    ]

    with pytest.raises(ValueError, match="chunk_set_id"):
        await client.context_group_siblings(anchors, max_chunks_per_group=2)


async def test_context_group_siblings_batches_are_read_concurrently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """起点が 1 回の SQL の上限を超えたときの複数回の SQL は、並行に読む(#3461)。"""
    size = oracle_module._CONTEXT_ANCHOR_BATCH_SIZE
    anchors = [_anchor(f"a{index}", index=100, chunk_set_id="set-a") for index in range(size + 1)]
    client = OracleClient(settings=Settings.model_construct())
    started: list[str] = []
    both_started = asyncio.Event()

    async def fake_fetch_all(
        statement: str, binds: Mapping[str, object] | None = None
    ) -> list[dict[str, object]]:
        started.append(str((binds or {})["ca_chunk_0"]))
        if len(started) == 2:
            both_started.set()
        # 直列に読むと 2 回目の SQL が始まらず、ここで時間切れになる。
        await asyncio.wait_for(both_started.wait(), timeout=5)
        return []

    monkeypatch.setattr(client, "_fetch_all", fake_fetch_all)

    assert await client.context_group_siblings(anchors, max_chunks_per_group=2) == []
    assert sorted(started) == ["a0", f"a{size}"]


def test_anchor_positions_parses_integers_only() -> None:
    assert oracle_module._anchor_positions("0:1,12:3") == [(0, 1), (12, 3)]
    assert oracle_module._anchor_positions(None) == []


async def test_context_group_siblings_batch_sql_is_stable_for_any_batch_size() -> None:
    """起点の数に関係なく SQL の文は同じ(解析済みの文を使い回す)。"""
    size = oracle_module._CONTEXT_ANCHOR_BATCH_SIZE
    one = oracle_module._context_group_siblings_batch_sql(
        [(_anchor("a", index=1, chunk_set_id="set-a"), "grp-a", 1)], max_chunks_per_group=4
    )
    many = oracle_module._context_group_siblings_batch_sql(
        [(_anchor(f"a{i}", index=i, chunk_set_id="set-a"), f"grp-{i}", i) for i in range(size)],
        max_chunks_per_group=4,
    )

    assert one[0] == many[0]
    # 文書と chunk_set は起点の表の値(bind ではない)。
    assert ":filter_document_id" not in one[0]
    assert ":filter_chunk_set_id" not in one[0]
    assert "filter_document_id" not in one[1]
    # sibling の chunk ごとに 1 行(本文を起点ごとに読み直さない)。
    assert "GROUP BY chunk_id" in one[0]
    with pytest.raises(ValueError):
        oracle_module._context_group_siblings_batch_sql(
            [
                (_anchor(f"a{i}", index=i, chunk_set_id="set-a"), f"grp-{i}", i)
                for i in range(size + 1)
            ],
            max_chunks_per_group=4,
        )


def _hit(chunk_id: str, score: float, *, mode: str) -> RetrievedChunk:
    return RetrievedChunk(
        document_id="doc-1",
        chunk_id=chunk_id,
        text=chunk_id,
        score=score,
        metadata={"chunk_index": int(chunk_id.rsplit("-", 1)[1]), "retrieval_mode": mode},
    )


class _DelayedBranches(OracleClient):
    """vector と keyword の終わる順を変えられる OracleClient。"""

    def __init__(self, *, vector_delay: float, keyword_delay: float) -> None:
        super().__init__(
            settings=Settings.model_construct(
                rag_rrf_k=60, rag_hybrid_search_backend="oracle_separate_sql"
            )
        )
        self._vector_delay = vector_delay
        self._keyword_delay = keyword_delay

    async def vector_search(
        self,
        embedding: list[float],
        top_k: int,
        filters: dict[str, str] | None = None,
        *,
        query: str = "",
    ) -> list[RetrievedChunk]:
        await asyncio.sleep(self._vector_delay)
        return [_hit(f"c-{i}", 1.0 - i / 10, mode="vector") for i in (1, 2, 3)]

    async def keyword_search(
        self, query: str, top_k: int, filters: dict[str, str] | None = None
    ) -> list[RetrievedChunk]:
        await asyncio.sleep(self._keyword_delay)
        return [_hit(f"c-{i}", 0.5 - i / 10, mode="keyword") for i in (3, 4, 1)]


async def test_hybrid_search_result_does_not_depend_on_branch_completion_order() -> None:
    vector_first = await _DelayedBranches(vector_delay=0.0, keyword_delay=0.02).hybrid_search(
        "質問", [0.1], 3
    )
    keyword_first = await _DelayedBranches(vector_delay=0.02, keyword_delay=0.0).hybrid_search(
        "質問", [0.1], 3
    )

    assert [hit.model_dump() for hit in vector_first] == [hit.model_dump() for hit in keyword_first]
    # 両方に当たった c-1 / c-3 が上位(RRF)。経路ごとの上位を合併した4件を残す。
    assert [hit.chunk_id for hit in vector_first] == ["c-1", "c-3", "c-2", "c-4"]


class _SearchOracle:
    """検索文ごとに決まった候補を返し、後ろの検索文ほど早く終わる Oracle の代役。"""

    def __init__(self) -> None:
        self.searched: list[str] = []
        self.concurrent = 0
        self.max_concurrent = 0

    async def hybrid_search(
        self,
        query: str,
        embedding: list[float],
        top_k: int,
        mode: SearchMode = SearchMode.HYBRID,
        filters: dict[str, str] | None = None,
    ) -> list[RetrievedChunk]:
        self.searched.append(query)
        self.concurrent += 1
        self.max_concurrent = max(self.max_concurrent, self.concurrent)
        try:
            number = int(query.rsplit(" ", 1)[1])
            await asyncio.sleep(0.002 * (10 - number))
            ids = [(number + offset) % 7 for offset in range(4)]
            return [
                _hit(f"c-{chunk}", 1.0 - rank / 10, mode=mode.value)
                for rank, chunk in enumerate(ids)
            ]
        finally:
            self.concurrent -= 1

    async def chunk_set_first_page_contexts(self, chunk_set_ids: list[str]) -> dict[str, Any]:
        return {}

    async def context_group_siblings(
        self,
        anchors: list[RetrievedChunk],
        *,
        max_chunks_per_group: int,
        neighbor_child_count: int | None = None,
    ) -> list[RetrievedChunk]:
        return []


class _GenAi:
    async def embed(
        self, texts: list[str], *, input_type: str = "SEARCH_DOCUMENT"
    ) -> list[list[float]]:
        return [[float(len(text))] for text in texts]


def _dump(result: Any) -> tuple[list[tuple[str, float]], list[str]]:
    return (
        [(chunk.chunk_uid, chunk.metadata.get("rrf_score")) for chunk in result.child_chunks],
        [chunk.chunk_uid for chunk in result.all_chunks],
    )


async def _search(
    oracle: _SearchOracle, queries: list[str], state: _SearchState | None = None
) -> tuple[Any, _SearchState]:
    engine = AnswerEngine(Settings(), oracle=oracle, genai=_GenAi())  # type: ignore[arg-type]
    state = state or _SearchState()
    result = await engine._search(
        SearchRequest(query=queries[0], filters={"knowledge_base_id": "kb-1"}),
        state,
        retrieval_queries=queries,
        candidate_limit=6,
        expand_references=False,
    )
    return result, state


class _ManySearchOracle(_SearchOracle):
    """``search_many`` で検索文をまとめて読む Oracle の代役(結果は 1 本ずつの検索と同じ)。"""

    def __init__(self) -> None:
        super().__init__()
        self.batches: list[list[str]] = []
        self.reuses: list[Any] = []

    async def search_many(
        self,
        searches: list[tuple[str, list[float], SearchMode]],
        top_k: int,
        filters: dict[str, str] | None = None,
        reuse: Any = None,
    ) -> list[list[RetrievedChunk]]:
        self.batches.append([query for query, _, _ in searches])
        self.reuses.append(reuse)
        return [
            await _SearchOracle.hybrid_search(self, query, embedding, top_k, mode, filters)
            for query, embedding, mode in searches
        ]


async def test_search_reads_all_queries_in_one_batch() -> None:
    """検索文は 1 回の ``search_many`` でまとめて読み、結果は 1 本ずつ読むときと同じ(#1498)。"""
    queries = [f"検索文 {number}" for number in range(6)]

    one_by_one, _ = await _search(_SearchOracle(), queries)
    batch_oracle = _ManySearchOracle()
    batched, _ = await _search(batch_oracle, queries)

    assert batch_oracle.batches == [queries]
    assert _dump(batched) == _dump(one_by_one)
    assert _dump(batched)[0]


async def test_search_reuses_query_results_within_one_answer() -> None:
    """CRAG の 2 回目は、前の回と同じ検索文を読み直さず、結果は初めから検索したときと同じ。"""
    first_queries = [f"検索文 {number}" for number in range(4)]
    second_queries = [*first_queries, "検索文 5"]
    oracle = _ManySearchOracle()

    _, state = await _search(oracle, first_queries)
    oracle.batches.clear()
    reused, _ = await _search(oracle, second_queries, state)
    fresh, _ = await _search(_SearchOracle(), second_queries)

    assert oracle.batches == [["検索文 5"]]
    assert _dump(reused) == _dump(fresh)


async def test_search_passes_one_native_scope_reuse_per_answer() -> None:
    """同じ回答の後の検索は範囲の解決を使い回し、別の回答とは共有しない(#5184)。"""
    oracle = _ManySearchOracle()

    _, state = await _search(oracle, ["検索文 1"])
    await _search(oracle, ["検索文 2"], state)
    _, other = await _search(oracle, ["検索文 3"])

    assert oracle.reuses == [
        state.native_scope_reuse,
        state.native_scope_reuse,
        other.native_scope_reuse,
    ]
    assert isinstance(state.native_scope_reuse, oracle_module.NativeScopeReuse)
    assert other.native_scope_reuse is not state.native_scope_reuse


def test_pool_max_uses_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    created: list[dict[str, object]] = []

    def fake_create_pool(**kwargs: object) -> object:
        created.append(kwargs)
        return object()

    monkeypatch.setattr(oracle_module, "_SHARED_ORACLE_POOL", None)
    fake_oracledb: Callable[[str], object] = lambda name: type(  # noqa: E731
        "FakeOracledb",
        (),
        {"create_pool": staticmethod(fake_create_pool), "POOL_GETMODE_TIMEDWAIT": 3},
    )
    monkeypatch.setattr("app.clients.oracle.importlib.import_module", fake_oracledb)
    settings = Settings.model_construct(
        oracle_user="rag_app",
        oracle_password="db-secret",
        oracle_dsn="ragdb_high",
        oracle_client_lib_dir="",
        oracle_wallet_dir="",
        oracle_wallet_password="",
        oracle_pool_max=16,
    )

    OracleClient(settings=settings).connection_pool()

    assert created[0]["max"] == 16
    assert Settings.model_fields["oracle_pool_max"].default == 16


# 検索文をまとめた検索(#1498)の代役の DB。branch ごとの候補(chunk の番号と score の順)を持つ。
_VECTOR_HITS: dict[float, list[tuple[int, float]]] = {
    1.0: [(1, 0.91), (2, 0.82), (3, 0.82), (5, 0.4)],
    2.0: [(3, 0.88), (4, 0.7), (1, 0.69)],
    3.0: [(6, 0.95), (1, 0.5)],
}
_KEYWORD_HITS: dict[str, list[tuple[int, float]]] = {
    "規程": [(2, 0.37), (7, 0.2), (1, 0.12)],
    "保管": [(4, 0.5), (3, 0.5)],
}


def _db_row(number: int) -> dict[str, object]:
    return {
        "document_id": f"doc-{number % 2}",
        "chunk_id": f"c-{number}",
        "chunk_text": f"本文 {number}",
        "metadata_json": f'{{"chunk_index": {number}, "chunk_group_id": "g-{number}"}}',
        "chunk_index": number,
        "chunk_set_id": "set-a",
        "recipe_id": "recipe-a",
        "recipe_slot_no": 1,
        "file_name": f"f{number % 2}.pdf",
        "category_name": None,
        "superseded_by_document_id": "doc-new" if number == 5 else None,
    }


def _search_settings() -> Settings:
    return Settings.model_construct(
        oci_genai_embedding_dim=1,
        rag_min_similarity=0.05,
        rag_rrf_k=60,
        rag_hybrid_search_backend="oracle_separate_sql",
    )


def _text_query(query: str) -> str:
    text_query = oracle_module._oracle_text_query(query, settings=_search_settings())
    assert text_query is not None
    return text_query


def _first_value(vector: object) -> float:
    return float(list(vector)[0])  # type: ignore[call-overload]


async def _fake_search_db(
    statement: str, binds: Mapping[str, object] | None = None
) -> list[dict[str, object]]:
    """検索文 1 本ずつの vector / keyword の検索の SQL に答える。"""
    binds = dict(binds or {})
    by_text = {_text_query(word): hits for word, hits in _KEYWORD_HITS.items()}
    if "embedding" in binds:
        return [
            {**_db_row(number), "score": score}
            for number, score in _VECTOR_HITS[_first_value(binds["embedding"])]
        ]
    if "query" in binds:
        return [
            {**_db_row(number), "score": score} for number, score in by_text[str(binds["query"])]
        ]
    if "keyword_chunk_ids" in binds:
        import json

        return [
            _db_row(int(cid.rsplit("-", 1)[1]))
            for cid in json.loads(str(binds["keyword_chunk_ids"]))
        ]
    raise AssertionError(f"検索の SQL ではありません: {statement[:80]}")


async def test_search_many_matches_hybrid_search_per_query(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``search_many`` の結果(候補・順位・score・本文・metadata)は、検索文ごとの
    ``hybrid_search`` と同じ。vector だけの検索文と、keyword の語が無い検索文も含む(#1498)。"""
    monkeypatch.setattr(
        oracle_module,
        "resolve_vector_index_adapter",
        lambda settings: type("Params", (), {"target_accuracy": 95})(),
    )
    client = OracleClient(settings=_search_settings())
    statements: list[str] = []

    async def fetch(statement: str, binds: Mapping[str, object] | None = None) -> Any:
        statements.append(statement)
        return await _fake_search_db(statement, binds)

    monkeypatch.setattr(client, "_fetch_all", fetch)
    searches = [
        ("規程", [1.0], SearchMode.HYBRID),
        ("保管", [2.0], SearchMode.HYBRID),
        ("保管", [3.0], SearchMode.VECTOR),
        ("？！--", [3.0], SearchMode.HYBRID),
        ("規程", [1.0], SearchMode.KEYWORD),
    ]
    filters = {"knowledge_base_id": "kb-1"}

    expected = [
        await client.hybrid_search(query, embedding, 3, mode=mode, filters=filters)
        for query, embedding, mode in searches
    ]
    statements.clear()
    batched = await client.search_many(searches, 3, filters)

    assert [[hit.model_dump() for hit in hits] for hits in batched] == [
        [hit.model_dump() for hit in hits] for hits in expected
    ]
    # metadata の key の順も同じ(引用・記録の JSON が変わらない)。
    assert [[list(hit.metadata) for hit in hits] for hits in batched] == [
        [list(hit.metadata) for hit in hits] for hits in expected
    ]
    # vector 4 本、全文の原スコア 3 本、全文の本文読取り 3 本。CONTAINS は各分岐で 1 回だけ。
    assert len(statements) == 10
    assert sum("CONTAINS(" in statement for statement in statements) == 3
    assert batched[0]
    assert batched[3]


@pytest.mark.parametrize("limit", [0, 2])
async def test_hybrid_keeps_union_of_channel_candidates(
    monkeypatch: pytest.MonkeyPatch, limit: int
) -> None:
    """経路ごとの上位を合併し、片経路だけの候補も後段の融合へ残す(#4956)。"""
    client = OracleClient(settings=_search_settings())

    async def fetch(sql: str, binds: Mapping[str, object] | None = None) -> Any:
        rows = await _fake_search_db(sql, binds)
        return rows[: limit or None] if "CONTAINS(" in sql or "VECTOR_DISTANCE(" in sql else rows

    monkeypatch.setattr(client, "_fetch_all", fetch)
    single = await client.hybrid_search("規程", [1.0], limit)
    (batched,) = await client.search_many([("規程", [1.0], SearchMode.HYBRID)], limit)
    expected = {"c-1", "c-2", "c-7"} if limit else {"c-1", "c-2", "c-3", "c-5", "c-7"}
    assert {hit.chunk_id for hit in single} == expected
    assert [hit.model_dump() for hit in batched] == [hit.model_dump() for hit in single]
    assert all(hit.metadata["retrieval_fused_count"] == len(expected) for hit in single)
    assert all(hit.metadata["retrieval_fusion_dropped_count"] == 0 for hit in single)


def test_vector_search_decides_the_document_set_before_the_nearest_neighbors() -> None:
    """vector の検索は文書の側の条件で文書の集合を先に決める（#2800）。

    chunk には chunk の側の条件だけを付ける。条件を 1 つの WHERE に並べると、ナレッジベースの
    所属・重複の文書の正本・有効期間の副問い合わせを optimizer が行ごとの FILTER にし、近傍の
    検索が chunk の全件の走査になっていた。
    """
    filters = {"knowledge_base_id": "kb-1", "content_kind": "table"}
    where_sql, binds = oracle_module._oracle_retrieval_where(filters)
    document_sql, chunk_sql, split_binds = oracle_module._oracle_retrieval_where_split(filters)

    assert split_binds == binds
    # 検索の条件そのものも、文書の集合を先に決める形（同じ条件を分けただけ）。
    assert where_sql == (
        f"c.document_id IN (SELECT d.document_id FROM rag_documents d WHERE {document_sql})"
        f" AND {chunk_sql}"
    )
    assert "rag_document_knowledge_bases" in document_sql and "c." not in document_sql.replace(
        "duplicate_d.", ""
    )
    assert "active_cs.chunk_set_id = c.chunk_set_id" in chunk_sql and "content_kind" in chunk_sql
    statement = oracle_module._vector_search_sql(
        select_list="c.chunk_id",
        embedding_bind="embedding",
        document_sql=document_sql,
        chunk_sql=chunk_sql,
        fetch_clause=oracle_module._oracle_vector_fetch_clause(top_k=10, target_accuracy=90),
    )
    assert "WHERE c.document_id IN (SELECT d.document_id FROM rag_documents d WHERE " in statement
    assert "ORDER BY VECTOR_DISTANCE(e.embedding, :embedding, COSINE)\n" in statement
    assert "JOIN rag_chunk_embeddings e ON e.chunk_id = c.chunk_id" in statement


def test_keyword_search_reads_scoped_scores_directly() -> None:
    """SCORE は全文の索引だけの query block で確定し、範囲・結合・件数は外で掛ける(#5029)。"""
    where_sql, _ = oracle_module._oracle_retrieval_where({"knowledge_base_id": "kb-1"})
    statement = oracle_module._keyword_search_sql(query_bind="query", where_sql=where_sql, top_k=10)
    assert statement.count("CONTAINS(") == 1
    inner = statement[statement.index("FROM (") : statement.index(") t")]
    # SCORE と同じ query block では表の列・結合・範囲を読まない（ROWID と SCORE だけ）。
    assert "SELECT ROWID AS text_rowid, SCORE(1) AS text_score, ROWNUM AS text_position" in inner
    assert "JOIN" not in inner and "rag_document_knowledge_bases" not in inner
    assert "JOIN rag_chunks c ON c.ROWID = t.text_rowid" in statement
    assert "t.text_score / 100 AS score" in statement
    assert "WITH text_hits" not in statement and "/*+" not in statement
    assert "chunk_text" not in statement and "embedding" not in statement
    assert "rag_document_knowledge_bases" in statement
    assert "FETCH FIRST 10 ROWS ONLY" in statement
    assert "FETCH FIRST" not in oracle_module._keyword_search_sql(
        query_bind="query", where_sql=where_sql
    )


@pytest.mark.parametrize("limit", [-1, True, "10"])
def test_keyword_score_query_rejects_invalid_limit(limit: Any) -> None:
    with pytest.raises(ValueError, match="top_k"):
        oracle_module._keyword_search_sql(query_bind="query", where_sql="1=1", top_k=limit)


class _ArraySizeCursor(_PlainCursor):
    prefetchrows = 2
    arraysize = 100

    def execute(  # type: ignore[override]
        self, statement: str, parameters: Mapping[str, object] | None = None
    ) -> None:
        self._calls.append((self.prefetchrows, self.arraysize))


def test_fetch_all_sets_rows_per_round_trip_only_in_scope() -> None:
    connection = _Connection(_ArraySizeCursor)

    oracle_module._fetch_all(connection, "SELECT chunk_id, chunk_text FROM t", {})  # type: ignore[arg-type]
    with read_rows_per_round_trip(1000):
        oracle_module._fetch_all(connection, "SELECT chunk_id, chunk_text FROM t", {})  # type: ignore[arg-type]

    assert connection.calls == [(2, 100), (1000, 1000)]
    with pytest.raises(ValueError), read_rows_per_round_trip(0):
        pass


def _pool_settings(**values: Any) -> Settings:
    return Settings.model_construct(
        oracle_user="rag_app",
        oracle_password="db-secret",
        oracle_dsn="ragdb_high",
        oracle_client_lib_dir="",
        oracle_wallet_dir="",
        oracle_wallet_password="",
        **values,
    )


def _capture_pool_creation(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    created: list[dict[str, object]] = []

    def fake_create_pool(**kwargs: object) -> object:
        created.append(kwargs)
        return object()

    monkeypatch.setattr(oracle_module, "_SHARED_ORACLE_POOL", None)
    monkeypatch.setattr(oracle_module, "_SHARED_ORACLE_POOL_MIN", 1)
    fake_oracledb: Callable[[str], object] = lambda name: type(  # noqa: E731
        "FakeOracledb",
        (),
        {"create_pool": staticmethod(fake_create_pool), "POOL_GETMODE_TIMEDWAIT": 3},
    )
    monkeypatch.setattr("app.clients.oracle.importlib.import_module", fake_oracledb)
    return created


def test_warm_oracle_pool_opens_min_connections(monkeypatch: pytest.MonkeyPatch) -> None:
    """backend の起動時は ``RAG_ORACLE_POOL_MIN`` 本、それ以外のプロセスは 1 本から(#1498)。"""
    created = _capture_pool_creation(monkeypatch)

    OracleClient(settings=_pool_settings(oracle_pool_max=16, oracle_pool_min=4)).connection_pool()
    monkeypatch.setattr(oracle_module, "_SHARED_ORACLE_POOL", None)
    assert oracle_module.warm_oracle_pool(_pool_settings(oracle_pool_max=16, oracle_pool_min=4))
    # 作り直す pool も同じ min。上限を超える min は上限にする。
    monkeypatch.setattr(oracle_module, "_SHARED_ORACLE_POOL", None)
    OracleClient(settings=_pool_settings(oracle_pool_max=2, oracle_pool_min=4)).connection_pool()

    assert [kwargs["min"] for kwargs in created] == [1, 4, 2]
    assert Settings.model_fields["oracle_pool_min"].default == 4


def test_warm_oracle_pool_skips_without_connection_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created = _capture_pool_creation(monkeypatch)

    assert not oracle_module.warm_oracle_pool(
        Settings.model_construct(oracle_user="", oracle_password="", oracle_dsn="")
    )
    assert created == []
    assert oracle_module._SHARED_ORACLE_POOL_MIN == 1


async def test_search_collapses_chunks_with_same_text(monkeypatch: pytest.MonkeyPatch) -> None:
    """本文が同じ chunk(同じ内容の文書を 2 回取り込んだもの)は候補で 1 件にまとめる(#2147)。

    代表は chunk_id の最小のもので、vector と keyword で同じ代表になり、融合で 1 件に数える。
    1 本ずつの検索と ``search_many`` の結果は同じ。
    """
    monkeypatch.setattr(
        oracle_module,
        "resolve_vector_index_adapter",
        lambda settings: type("Params", (), {"target_accuracy": 95})(),
    )
    duplicate = {8: "同じ本文", 9: "同じ本文"}

    def row(number: int, score: float) -> dict[str, object]:
        base = _db_row(number)
        return {**base, "chunk_text": duplicate.get(number, base["chunk_text"]), "score": score}

    vector = [(9, 0.9), (8, 0.9), (1, 0.5)]
    keyword = [(8, 0.4), (9, 0.4), (2, 0.3)]

    async def fetch(statement: str, binds: Mapping[str, object] | None = None) -> Any:
        binds = dict(binds or {})
        if "embedding" in binds:
            return [row(number, score) for number, score in vector]
        if "query" in binds:
            return [row(number, score) for number, score in keyword]
        if "keyword_chunk_ids" in binds:
            import json

            return [
                row(int(cid.rsplit("-", 1)[1]), 0)
                for cid in json.loads(str(binds["keyword_chunk_ids"]))
            ]
        # まとめた SQL(vector と keyword は別の SQL で、どちらも branch 0)。
        hits = vector if "embedding_0" in binds else keyword
        return [
            {**row(number, score), "rank_0": rank, "score_0": score}
            for rank, (number, score) in enumerate(hits, start=1)
        ]

    client = OracleClient(settings=_search_settings())
    monkeypatch.setattr(client, "_fetch_all", fetch)

    vector_hits = await client.vector_search([1.0], 3)
    hybrid = await client.hybrid_search("規程", [1.0], 5)
    (batched,) = await client.search_many([("規程", [1.0], SearchMode.HYBRID)], 5)

    assert [hit.chunk_id for hit in vector_hits] == ["c-8", "c-1"]
    # native と同じく、重複除去の代表行が持つ原順位を保ち、詰め直さない。
    assert [hit.metadata["vector_rank"] for hit in vector_hits] == [2, 3]
    # 両方の候補にある代表 c-8 が先頭。同じ本文の c-9 は出ない。
    assert hybrid[0].chunk_id == "c-8"
    assert sorted(hit.chunk_id for hit in hybrid) == ["c-1", "c-2", "c-8"]
    assert hybrid[0].metadata["retrieval_mode"] == "hybrid"
    assert [hit.model_dump() for hit in batched] == [hit.model_dump() for hit in hybrid]


class _OneHitPerQueryOracle(_SearchOracle):
    """検索文ごとに別の 1 件を返す Oracle の代役(融合の票の重みを確かめる)。"""

    def __init__(self, hits: dict[str, str]) -> None:
        super().__init__()
        self.hits = hits

    async def hybrid_search(
        self,
        query: str,
        embedding: list[float],
        top_k: int,
        mode: SearchMode = SearchMode.HYBRID,
        filters: dict[str, str] | None = None,
    ) -> list[RetrievedChunk]:
        return [_hit(self.hits[query], 1.0, mode=mode.value)]


async def test_additional_queries_share_the_additional_budget() -> None:
    """追加検索文は原質問と同じく hybrid で検索し、追加検索文の予算を等分する。"""
    oracle = _OneHitPerQueryOracle({"原": "c-0", "派生 1": "c-1", "派生 2": "c-2", "規定": "c-3"})
    engine = AnswerEngine(Settings(), oracle=oracle, genai=_GenAi())  # type: ignore[arg-type]
    result = await engine._search(
        SearchRequest(query="原", filters={"knowledge_base_id": "kb-1"}),
        _SearchState(),
        retrieval_queries=["原", "派生 1", "派生 2", "規定"],
        candidate_limit=6,
        expand_references=False,
    )
    scores = {chunk.chunk_id: chunk.metadata.get("rrf_score") for chunk in result.child_chunks}
    assert scores["c-0"] == pytest.approx(0.7 / 61)
    assert scores["c-3"] == pytest.approx(0.1 / 61)
    assert scores["c-1"] == scores["c-2"]
    assert scores["c-1"] < scores["c-0"]


class _QueryGenAi:
    """検索文ごとに決まった埋め込み(代役の DB の vector の候補の key)を返す。"""

    def __init__(self, vectors: Mapping[str, float]) -> None:
        self._vectors = vectors

    async def embed(
        self, texts: list[str], *, input_type: str = "SEARCH_DOCUMENT"
    ) -> list[list[float]]:
        return [[self._vectors[text]] for text in texts]


class _Observation:
    def request(self, value: object, *, schema: object = None) -> None:
        pass

    def response(self, value: object) -> None:
        pass

    def usage(self, value: object) -> None:
        pass

    def display(self, *args: object, **kwargs: object) -> None:
        pass


async def test_injected_search_reports_db_search_stages_and_channels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """回答に注入する検索(``AnswerEngine._search`` を回答の thread から ``_run_on_loop`` で呼ぶ)は、
    実の ``OracleClient.search_many`` の DB の検索を処理の経過の段(ベクトル検索・全文検索)にし、
    候補に検索の経路(``adb_hybrid.retrieval_channels``)を書く(#3443)。"""
    monkeypatch.setattr(
        oracle_module,
        "resolve_vector_index_adapter",
        lambda settings: type("Params", (), {"target_accuracy": 95})(),
    )
    client = OracleClient(settings=_search_settings())
    monkeypatch.setattr(client, "_fetch_all", _fake_search_db)

    async def no_first_pages(chunk_set_ids: list[str]) -> dict[str, Any]:
        return {}

    async def no_siblings(
        anchors: list[RetrievedChunk],
        *,
        max_chunks_per_group: int,
        neighbor_child_count: int | None = None,
    ) -> list[RetrievedChunk]:
        return []

    monkeypatch.setattr(client, "chunk_set_first_page_contexts", no_first_pages)
    monkeypatch.setattr(client, "context_group_siblings", no_siblings)
    engine = AnswerEngine(
        _search_settings(),
        oracle=client,
        genai=_QueryGenAi({"規程": 1.0, "保管": 2.0}),  # type: ignore[arg-type]
    )
    observed: list[tuple[str, str, str]] = []

    @contextmanager
    def observer(operation: str, model: str) -> Iterator[_Observation]:
        observed.append(("start", operation, model))
        try:
            yield _Observation()
        finally:
            observed.append(("end", operation, model))

    loop = asyncio.get_running_loop()

    def in_answer_thread() -> Any:
        # 回答は thread で動き、注入した検索を event loop で実行して待つ(`_answer_sync`)。
        with bind_trace_observer(observer):
            return answer_engine_module._run_on_loop(
                lambda: engine._search(
                    SearchRequest(query="規程", filters={"knowledge_base_id": "kb-1"}),
                    _SearchState(),
                    retrieval_queries=["規程", "保管"],
                    candidate_limit=6,
                    expand_references=False,
                ),
                loop,
            )

    result = await asyncio.to_thread(in_answer_thread)

    # vector と keyword の検索は並行に読み、それぞれ 1 つの段になる(段は重なる)。続く前後の文脈・
    # 文書の先頭頁は最終根拠の選択後に読み、候補検索には出さない。
    # 参照先・実体・関係情報もここでは広げない。
    started = [entry[2] for entry in observed if entry[0] == "start"]
    assert sorted(started[:2]) == sorted([VECTOR_SEARCH_STAGE, TEXT_SEARCH_STAGE])
    assert started[2:] == [
        "検索結果の統合（RRF）",
        CONTEXT_SIBLINGS_STAGE,
    ]
    assert sorted(entry[2] for entry in observed if entry[0] == "end") == sorted(started)
    assert {entry[1] for entry in observed} == {"stage"}

    channels = {
        chunk.chunk_uid: chunk.metadata["adb_hybrid"]["retrieval_channels"]
        for chunk in result.child_chunks
    }
    # 「規程」(q1) の vector と keyword の両方と「保管」(q2) の vector、q1 の keyword だけ、
    # q2 の両方(追加検索文も全文検索に使う。#5151)。
    assert channels["c-1"] == ["keyword:oracle_text:q1", "vector:q1", "vector:q2"]
    assert channels["c-7"] == ["keyword:oracle_text:q1"]
    assert channels["c-4"] == ["keyword:oracle_text:q2", "vector:q2"]
    # 並べ替えに効く値は書かない(文脈の選択の点数を変えない)。
    assert all(
        set(chunk.metadata["adb_hybrid"]) == {"retrieval_channels"} for chunk in result.child_chunks
    )
    records = [_stored_chunk_answer_record(chunk) for chunk in result.child_chunks]
    line = step_details.channel_line(records)
    assert "そのほか" not in line
    assert "ベクトルと全文の両方" in line
    assert "全文だけ" in line


async def test_injected_search_reports_stages_after_db_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """回答に注入する検索は、DB の検索の後の工程(前後の文脈・図の切り出し・文書の先頭ページ)と、
    切った起点からの検索拡張(参照先・実体。#5389)を「文書の検索」の子の段にする(#3464)。
    各工程の処理は段の中で行う。"""
    client = _SearchOracle()
    settings = Settings(
        rag_reference_expansion_enabled=True,
        rag_entity_expansion_enabled=True,
    )
    engine = AnswerEngine(settings, oracle=client, genai=_GenAi())  # type: ignore[arg-type]
    observed: list[tuple[str, str]] = []
    open_stages: list[str] = []
    ran: list[tuple[str, tuple[str, ...]]] = []

    @contextmanager
    def observer(operation: str, model: str) -> Iterator[_Observation]:
        observed.append(("start", model))
        open_stages.append(model)
        try:
            yield _Observation()
        finally:
            open_stages.remove(model)
            observed.append(("end", model))

    def recording(name: str, value: object) -> Callable[..., Any]:
        async def run(*args: object, **kwargs: object) -> object:
            ran.append((name, tuple(open_stages)))
            return value

        return run

    monkeypatch.setattr(client, "context_group_siblings", recording("siblings", []))
    monkeypatch.setattr(engine, "_reference_expansion", recording("references", {}))
    monkeypatch.setattr(engine, "_entity_expansion", recording("entities", []))
    monkeypatch.setattr(engine, "_attach_images", True)
    monkeypatch.setattr(engine, "_materialize_image_evidence", recording("images", None))
    monkeypatch.setattr(client, "chunk_set_first_page_contexts", recording("first_pages", {}))
    image_metadata = '{"image_evidence": [{"image_id": "img-1"}]}'
    original_hybrid_search = client.hybrid_search

    async def hits_with_images(*args: Any, **kwargs: Any) -> list[RetrievedChunk]:
        hits = await original_hybrid_search(*args, **kwargs)
        return [
            hit.model_copy(
                update={
                    "metadata": {
                        **hit.metadata,
                        "chunk_set_id": "set-a",
                        "engine_metadata_json": image_metadata,
                    }
                }
            )
            for hit in hits
        ]

    monkeypatch.setattr(client, "hybrid_search", hits_with_images)
    state = _SearchState(work_dir=Path("unused"))
    loop = asyncio.get_running_loop()

    def in_answer_thread() -> Any:
        with bind_trace_observer(observer):
            return answer_engine_module._run_on_loop(
                lambda: search_with_expansions(
                    engine,
                    SearchRequest(query="検索文 1", filters={"knowledge_base_id": "kb-1"}),
                    state,
                    retrieval_queries=["検索文 1"],
                    candidate_limit=4,
                ),
                loop,
            )

    await asyncio.to_thread(in_answer_thread)

    expected = [
        "検索結果の統合（RRF）",
        CONTEXT_SIBLINGS_STAGE,
        IMAGE_EVIDENCE_STAGE,
        REFERENCE_EXPANSION_STAGE,
        ENTITY_EXPANSION_STAGE,
    ]
    # 段は順に開いて閉じる(重ならない)。
    assert observed == [(event, name) for name in expected for event in ("start", "end")]
    # 各工程の処理は、その工程の段の中で行う。
    stage_of = {
        "siblings": CONTEXT_SIBLINGS_STAGE,
        "references": REFERENCE_EXPANSION_STAGE,
        "entities": ENTITY_EXPANSION_STAGE,
        "images": IMAGE_EVIDENCE_STAGE,
    }
    assert {name for name, _stages in ran} == set(stage_of)
    assert all(stages == (stage_of[name],) for name, stages in ran)


async def test_search_stages_are_skipped_when_there_is_nothing_to_do() -> None:
    """行うことの無い工程(無効・対象が無い・読んだ後)は段を出さない(#3464)。"""
    observed: list[str] = []

    @contextmanager
    def observer(operation: str, model: str) -> Iterator[_Observation]:
        observed.append(model)
        yield _Observation()

    client = _SearchOracle()
    settings = Settings(
        rag_reference_expansion_enabled=False,
        rag_entity_expansion_enabled=False,
    )
    engine = AnswerEngine(settings, oracle=client, genai=_GenAi())  # type: ignore[arg-type]
    state = _SearchState()
    request = SearchRequest(query="検索文 1", filters={"knowledge_base_id": "kb-1"})
    with bind_trace_observer(observer):
        await engine._search(request, state, retrieval_queries=["検索文 1"], candidate_limit=4)
        first = list(observed)
        observed.clear()
        # 同じ回答の 2 回目の検索(CRAG の探し直しなど)は、読み終えた文書の背景を読まない。
        await engine._search(request, state, retrieval_queries=["検索文 1"], candidate_limit=4)

    # 候補の chunk は chunk_set を持たず(文書の背景を読まない)、足した根拠も無い。
    assert first == [
        "検索結果の統合（RRF）",
        CONTEXT_SIBLINGS_STAGE,
    ]
    assert observed == first


async def test_original_anchors_stage_only_for_derived_candidates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """派生の chunk の原文を読むときだけ「要約・抽出値の原文の読み込み」の段にする(#3464)。"""
    observed: list[str] = []

    @contextmanager
    def observer(operation: str, model: str) -> Iterator[_Observation]:
        observed.append(model)
        yield _Observation()

    engine = AnswerEngine(Settings(), oracle=_SearchOracle(), genai=_GenAi())  # type: ignore[arg-type]
    plain = _hit("c-1", 1.0, mode="hybrid")
    derived = plain.model_copy(
        update={"metadata": {**plain.metadata, "content_kind": "section_summary"}}
    )

    async def resolve(*args: object, **kwargs: object) -> list[RetrievedChunk]:
        return [plain]

    monkeypatch.setattr(engine, "_resolve_original_anchors", resolve)
    with bind_trace_observer(observer):
        assert await engine._original_anchors(_SearchState(), [plain], {}, filters={}) == [plain]
        assert observed == []
        assert await engine._original_anchors(_SearchState(), [derived], {}, filters={}) == [plain]
    assert observed == [DERIVED_SOURCE_STAGE]


async def test_search_trace_uses_actual_sql_inputs_and_outputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """検索文ごとの SQL bind と返却結果を記録し、埋め込みや本文は表示しない。"""
    monkeypatch.setattr(
        oracle_module,
        "resolve_vector_index_adapter",
        lambda settings: type("Params", (), {"target_accuracy": 95})(),
    )
    client = OracleClient(settings=_search_settings())
    executed: list[Mapping[str, object]] = []
    displays: dict[str, Any] = {}

    async def fetch(statement: str, binds: Mapping[str, object] | None = None) -> Any:
        executed.append(binds or {})
        return await _fake_search_db(statement, binds)

    class Observation(_Observation):
        def __init__(self, name: str) -> None:
            self.name = name

        def display(self, *args: object, **kwargs: Any) -> None:
            displays[self.name] = kwargs["details"]

    @contextmanager
    def observer(operation: str, name: str) -> Iterator[Observation]:
        yield Observation(name)

    monkeypatch.setattr(client, "_fetch_all", fetch)
    with bind_trace_observer(observer):
        result = await client.search_many(
            [
                ("規程", [1.0], SearchMode.HYBRID),
                ("保管", [2.0], SearchMode.HYBRID),
            ],
            3,
            {"knowledge_base_id": "kb-1"},
        )
    assert len(result) == 2
    text = str(displays[TEXT_SEARCH_STAGE])
    for binds in executed:
        if "query" in binds:
            assert str(binds["query"]) in text
    assert "規程" in text and "保管" in text
    assert "Oracle Text SCORE（大きい順）" in text
    vector = str(displays[VECTOR_SEARCH_STAGE])
    assert "コサイン類似度（1 − COSINE 距離・大きい順）" in vector
    assert "埋め込みを直接指定" not in vector
    assert "取得件数（重複除去前）" in text and "重複除去後" in text
    assert "embedding" not in vector


async def test_search_trace_records_empty_results(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        oracle_module,
        "resolve_vector_index_adapter",
        lambda settings: type("Params", (), {"target_accuracy": 95})(),
    )
    client = OracleClient(settings=_search_settings())
    details: list[object] = []

    async def fetch(*args: object, **kwargs: object) -> list[dict[str, object]]:
        return []

    class Observation(_Observation):
        def display(self, *args: object, **kwargs: Any) -> None:
            details.append(kwargs["details"])

    @contextmanager
    def observer(*args: object) -> Iterator[Observation]:
        yield Observation()

    monkeypatch.setattr(client, "_fetch_all", fetch)
    with bind_trace_observer(observer):
        assert await client.search_many([("合成の空結果", [1.0], SearchMode.HYBRID)], 3) == [[]]
    assert len(details) == 2
    assert all(
        "取得件数（重複除去前） 0 件" in str(detail) and "該当なし" in str(detail)
        for detail in details
    )


async def test_weighted_rrf_uses_raw_lists_once_and_records_actual_contributions() -> None:
    oracle = _OneHitPerQueryOracle({"q": "c-0", "a": "c-1", "b": "c-2"})
    engine = AnswerEngine(Settings(), oracle=oracle, genai=_GenAi())  # type: ignore[arg-type]
    state = _SearchState()
    result = await engine._search(
        SearchRequest(query="q", filters={"knowledge_base_id": "kb-1"}),
        state,
        retrieval_queries=["q", "a", "b", "a", "q"],
        expand_references=False,
    )
    record = next(s for s in state.retrieval_stages if s["stage"] == "candidate_fusion")["rrf"]
    assert len(record["lists"]) == 3
    assert [r["weight"] for r in record["lists"]] == pytest.approx([0.7, 0.15, 0.15])
    assert record["unique_count"] == 3
    assert record["raw_count"] == 3
    scores = {c.chunk_id: c.metadata["rrf_score"] for c in result.child_chunks}
    assert scores == pytest.approx({"c-0": 0.7 / 61, "c-1": 0.15 / 61, "c-2": 0.15 / 61})
    for chunk_id, score in scores.items():
        assert state.chunks[chunk_id].metadata["rrf_score"] == pytest.approx(score)
        assert state.chunks[chunk_id].metadata["rrf_k"] == 60
        assert sum(
            c["contribution"] for c in record["contributions"] if c["chunk_id"] == chunk_id
        ) == pytest.approx(score)


async def test_raw_search_list_failure_keeps_other_list_weight(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.clients.oracle import SearchHits

    client = OracleClient(settings=_search_settings())

    async def fail(*args: Any, **kwargs: Any) -> None:
        raise TimeoutError("synthetic")

    async def empty(*args: Any, **kwargs: Any) -> None:
        pass

    monkeypatch.setattr(client, "_read_vector_branch", fail)
    monkeypatch.setattr(client, "_read_keyword_branch", empty)
    vector, keyword = await client.search_many(
        [("合成", [1.0], SearchMode.VECTOR), ("合成", [1.0], SearchMode.KEYWORD)], 5
    )
    assert isinstance(vector, SearchHits) and isinstance(keyword, SearchHits)
    assert vector.status == "failed"
    assert vector.error == "TimeoutError"
    assert isinstance(vector.failure, TimeoutError)
    assert keyword.status == "empty"


@pytest.mark.parametrize("native", [False, True])
def test_rrf_detail_record_uses_shared_safe_display_contract(native: bool) -> None:
    import json

    from pr_backend_core.chat_progress import ChatProgressStepDetails
    from rag_engine.retrieval.weighted_rrf import (
        RankedList,
        RrfWeights,
        fuse_rankings,
        fusion_details,
        source_weights,
    )

    weights = RrfWeights()
    sources = source_weights(["q"], weights)
    ranking = RankedList(
        "q",
        "hybrid" if native else "vector",
        ("synthetic-id",),
        native_scores=(0.016,) if native else (),
        sources=("原質問",),
        # 原生索引で読んだ混合検索（ベクトルの読み方の記録。#4198）。
        vector_retrieval={
            "method": "native_index",
            "scope_vector_chunks": 1,
            "exact_max_chunks": 0,
            "requested": 1,
            "expected": 1,
            "returned": 1,
            "shortage": False,
        }
        if native
        else {},
    )
    result = fuse_rankings([ranking], sources, weights, k=60)
    details = fusion_details(result, weights, sources, 60)
    model = ChatProgressStepDetails.model_validate(details)
    if native:
        from pathlib import Path

        fixture = (
            Path(__file__).resolve().parents[2] / "frontend/e2e/fixtures/native-only-rrf-trace.json"
        )
        assert details == json.loads(fixture.read_text(encoding="utf-8"))
    assert (
        json.loads(model.code[0].text)["contributions"][0]["fused_score"]
        == result.scores["synthetic-id"]
    )


async def test_all_failed_rankings_record_failure_and_are_not_cached() -> None:
    from app.clients.oracle import SearchHits

    class FailedOracle(_SearchOracle):
        async def search_many(
            self, searches: Any, top_k: int, filters: Any = None, reuse: Any = None
        ) -> Any:
            result = []
            for _ in searches:
                hits = SearchHits()
                hits.status = "failed"
                hits.error = "TimeoutError"
                result.append(hits)
            return result

    state = _SearchState()
    engine = AnswerEngine(Settings(), oracle=FailedOracle(), genai=_GenAi())  # type: ignore[arg-type]
    recorded: list[Any] = []

    class Observation(_Observation):
        def display(self, *args: object, **kwargs: object) -> None:
            if details := kwargs.get("details"):
                recorded.append(details)

    @contextmanager
    def observer(operation: str, name: str) -> Any:
        yield Observation()

    with bind_trace_observer(observer), pytest.raises(RuntimeError, match="すべての検索一覧"):
        await engine._search(
            SearchRequest(query="合成"), state, retrieval_queries=["合成"], expand_references=False
        )
    assert not state.search_hits
    assert len(recorded) == 1
    assert [r["status"] for r in recorded[0]["rrf"]["lists"]] == ["failed"]
    assert recorded[0]["rrf"]["unique_count"] == 0


def test_direct_hybrid_lookup_uses_configured_channel_ratios() -> None:
    vector = [_hit("c-1", 0.9, mode="vector"), _hit("c-2", 0.8, mode="vector")]
    keyword = [_hit("c-2", 9.0, mode="keyword"), _hit("c-3", 8.0, mode="keyword")]
    first = OracleClient(settings=Settings(rag_rrf_method_ratio=(9, 1)))
    second = OracleClient(settings=Settings(rag_rrf_method_ratio=(1, 9)))
    first_hits = first._fuse_hybrid_hits(vector, keyword)
    second_hits = second._fuse_hybrid_hits(vector, keyword)
    assert first_hits[0].metadata["rrf_score"] != second_hits[0].metadata["rrf_score"]
    assert first_hits[0].chunk_id == second_hits[0].chunk_id == "c-2"
    assert first_hits[0].score == pytest.approx(0.9 / 62 + 0.1 / 61, abs=1e-6)
    assert second_hits[0].score == pytest.approx(0.1 / 62 + 0.9 / 61, abs=1e-6)


async def test_keyword_list_without_a_search_expression_is_not_executed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.clients.oracle import SearchHits

    monkeypatch.setattr(oracle_module, "_oracle_text_query", lambda *args, **kwargs: None)
    client = OracleClient(settings=_search_settings())

    async def forbidden(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("検索式がないため SQL を実行しない")

    monkeypatch.setattr(client, "_read_keyword_branch", forbidden)
    (hits,) = await client.search_many([("?", [1.0], SearchMode.KEYWORD)], 5)
    assert isinstance(hits, SearchHits)
    assert hits.status == "not_executed"
    assert not hits


@pytest.mark.parametrize("mode", ["disabled", "page_scope", "no_match", "failed"])
async def test_expansion_records_actual_skip_empty_failure_and_reuse(
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
) -> None:
    import app.rag.answer_engine as module

    calls = []
    records: list[dict[str, Any]] = []

    async def plan(*args: Any, **kwargs: Any) -> list[Any]:
        calls.append(kwargs)
        if mode == "failed":
            raise RuntimeError("synthetic")
        return []

    monkeypatch.setattr(module, "plan_entity_expansion", plan)
    target = ENTITY_EXPANSION_STAGE

    class Observation(_Observation):
        def display(self, *args: object, **kwargs: Any) -> None:
            if params := kwargs.get("params"):
                records.append(params)

    @contextmanager
    def observer(operation: str, name: str) -> Iterator[_Observation]:
        yield Observation() if name == target else _Observation()

    settings = Settings(
        rag_entity_expansion_enabled=mode != "disabled",
        rag_entity_expansion_max_chunks=3,
    )
    engine = AnswerEngine(settings, oracle=_SearchOracle(), genai=_GenAi())  # type: ignore[arg-type]
    request = SearchRequest(query="検索文 1", filters={"knowledge_base_id": "kb-1"})
    state = _SearchState()
    with bind_trace_observer(observer):
        for _ in range(2):
            await search_with_expansions(
                engine,
                request,
                state,
                retrieval_queries=["検索文 1"],
                page_ranges=(
                    [{"document_id": "doc-x", "page_start": 1, "page_end": 1}]
                    if mode == "page_scope"
                    else ()
                ),
            )
    assert len(records) == 2
    assert len(calls) == (1 if mode in {"no_match", "failed"} else 0)
    expected_status = (
        "failed" if mode == "failed" else "completed" if mode == "no_match" else "skipped"
    )
    assert [record["status"] for record in records] == [expected_status] * 2
    assert [record["result_count"] for record in records] == [0, 0]
    assert [record["reused"] for record in records] == [False, mode in {"no_match", "failed"}]
    if mode == "failed":
        assert all(record["reason_code"] == "selection_failed" for record in records)
    if mode == "no_match":
        assert all(record["reason_code"] == "no_match" for record in records)


@pytest.mark.parametrize("ratio", [(1.0, 1.0), (9.0, 1.0), (1.0, 9.0), (0.0, 1.0)])
async def test_separate_sql_keeps_tied_ranks_and_matches_native_fusion(
    monkeypatch: pytest.MonkeyPatch, ratio: tuple[float, float]
) -> None:
    """同じ候補なら単独・一括・native の原順位による融合が一致する。"""
    settings = _search_settings().model_copy(update={"rag_rrf_method_ratio": ratio})
    client = OracleClient(settings)
    vector_rows = [{**_db_row(n), "score": score} for n, score in [(2, 0.9), (1, 0.8), (3, 0.7)]]
    text_rows = [{**_db_row(n), "score": score} for n, score in [(1, 0.8), (2, 0.8), (3, 0.5)]]

    async def vectors(*args: Any, **kwargs: Any) -> list[dict[str, object]]:
        return vector_rows

    async def keywords(*args: Any, **kwargs: Any) -> list[dict[str, object]]:
        return text_rows

    monkeypatch.setattr(client, "_vector_rows", vectors)
    monkeypatch.setattr(client, "_keyword_rows", keywords)
    direct = await client.hybrid_search("合成", [1.0], 3)
    keyword = await client.keyword_search("合成", 3)
    assert [h.metadata["keyword_rank"] for h in keyword] == [1, 1, 3]
    (batched,) = await client.search_many([("合成", [1.0], SearchMode.HYBRID)], 3)
    assert batched == direct
    native = oracle_module._merge_native_exact_rows(
        [
            {**row, "native_similarity": row["score"], "native_vector_score": 80}
            for row in vector_rows
        ],
        [
            {**row, "native_text_rank": rank, "native_text_score": row["score"]}
            for row, rank in zip(text_rows, [1, 1, 3], strict=True)
        ],
    )
    expected = oracle_module._apply_native_search_threshold(native, "hybrid", settings)
    assert [h.chunk_id for h in direct] == [r["chunk_id"] for r in expected]
    assert [h.score for h in direct] == pytest.approx([r["score"] for r in expected], abs=1e-6)


async def test_answer_fusion_keeps_keyword_original_ranks() -> None:
    class TiedOracle(_SearchOracle):
        async def search_many(
            self, searches: Any, top_k: int, filters: Any = None, reuse: Any = None
        ) -> Any:
            return [
                [
                    _hit(f"c-{n}", 0.8, mode="keyword").model_copy(
                        update={"metadata": {"retrieval_mode": "keyword", "keyword_rank": rank}}
                    )
                    for n, rank in [(1, 1), (2, 1), (3, 3)]
                ]
                if mode == SearchMode.KEYWORD
                else []
                for _, _, mode in searches
            ]

    state = _SearchState()
    engine = AnswerEngine(
        Settings(rag_hybrid_search_backend="oracle_separate_sql"),
        oracle=TiedOracle(),  # type: ignore[arg-type]
        genai=_GenAi(),  # type: ignore[arg-type]
    )
    await engine._search(
        SearchRequest(query="合成"), state, retrieval_queries=["合成"], expand_references=False
    )
    assert state.chunks["c-1"].metadata["rrf_score"] == state.chunks["c-2"].metadata["rrf_score"]
    assert float(str(state.chunks["c-3"].metadata["rrf_score"])) < float(
        str(state.chunks["c-2"].metadata["rrf_score"])
    )


async def test_keyword_hydration_rechecks_scope_and_preserves_raw_rank(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """本文を読む間に候補が範囲外になっても、残る候補の元スコア・順位を変えない。"""
    from app.rag.request_context import (
        AuditRequestContext,
        reset_audit_request_context,
        set_audit_request_context,
    )

    client = OracleClient(_search_settings())
    calls: list[tuple[str, dict[str, object]]] = []

    async def fetch(sql: str, binds: Mapping[str, object] | None = None) -> list[dict[str, object]]:
        calls.append((sql, dict(binds or {})))
        if "CONTAINS(" in sql:
            return [
                {"chunk_id": f"c-{n}", "score": score}
                for n, score in [(1, 0.9), (2, 0.9), (3, 0.5)]
            ]
        return [_db_row(3), _db_row(2)]

    monkeypatch.setattr(client, "_fetch_all", fetch)
    context = set_audit_request_context(
        AuditRequestContext(allowed_document_ids=frozenset({"doc-1"}))
    )
    try:
        hits = await client.keyword_search("合成", 3, {"knowledge_base_id": "kb-1"})
    finally:
        reset_audit_request_context(context)
    assert [h.chunk_id for h in hits] == ["c-2", "c-3"]
    assert [h.score for h in hits] == [0.9, 0.5]
    assert [h.metadata["keyword_rank"] for h in hits] == [1, 3]
    assert len(calls) == 2
    assert all("rag_document_knowledge_bases" in sql for sql, _ in calls)
    assert all("d.document_id IN (:access_document_id_0)" in sql for sql, _ in calls)
    assert all(binds["access_document_id_0"] == "doc-1" for _, binds in calls)
    assert all("active_cs.is_active = 1" in sql for sql, _ in calls)
    assert "CONTAINS(" not in calls[1][0]
    assert "keyword_chunk_ids" in calls[1][1]
