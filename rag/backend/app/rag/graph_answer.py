"""公開 Graph を手掛かりに、回答の候補となる現在の原文を読み直す。"""

import json
import logging
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256

from fastapi import HTTPException

from app.clients.graph_authorized import get_profile_scope, load_authorized_graph
from app.clients.graph_query import GraphSource, query_graph
from app.clients.oracle import (
    _NATIVE_SCOPE_JOINS,
    _SEARCH_HIT_COLUMNS,
    OracleClient,
    OracleConnectionProtocol,
    _fetch_all,
    _filter_id_values,
    _oracle_retrieval_where,
    _retrieved_chunk_from_row,
    oracle_error_log_fields,
)
from app.clients.oracle_read_stats import read_lobs_as_values
from app.rag.candidate_cap import CANDIDATE_FETCH_FACTOR, cap_candidates_per_document
from app.rag.graph_search import find_source
from app.schemas.graph_search import GraphSearchResult
from app.schemas.search import RetrievedChunk, SearchRequest

logger = logging.getLogger(__name__)

# 手で選んだ原文は、図の探索と同じ条件だけで読み直す。
_SUPPORTED = {"knowledge_base_id", "as_of", "large_category", "middle_category", "small_category"}

# KB ごとの順位を合わせる定数（順位の差をなだらかにする。通常の検索との合流は別）。
_RRF_K = 60


class GraphSourcesChanged(RuntimeError):
    """回答候補に加えた後の失効。古い原文をモデル・呼び出し元に渡さない。"""


@dataclass(frozen=True)
class GraphAnswer:
    filters: dict[str, str]
    chunks: list[RetrievedChunk]
    # 一部の KB だけ検索に失敗した。見つかった原文は使い、失敗は回答の記録に残す。
    error: Exception | None = None

    async def recheck(self, oracle: OracleClient) -> None:
        current = await oracle._run_transaction(
            lambda conn: _current(conn, [c.chunk_id for c in self.chunks], self.filters)
        )
        for chunk in self.chunks:
            other = current.get(chunk.chunk_id)
            if other is None or other.text != chunk.text:
                raise GraphSourcesChanged("Graph の原文を現在の検索条件で確認できません。")


def _read(
    conn: OracleConnectionProtocol, request: SearchRequest, depth: int, per_document: int
) -> GraphAnswer | None:
    profile = request.search_answer_profile_id
    if not profile or not request.filters.get("knowledge_base_id"):
        return None
    scope = get_profile_scope(conn, profile, for_answer=True)
    kbs = set(scope).intersection(_filter_id_values(request.filters["knowledge_base_id"]))
    if request.knowledge_base_ids:
        kbs.intersection_update(request.knowledge_base_ids)
    scores: dict[GraphSource, float] = defaultdict(float)
    error: Exception | None = None
    for kb in sorted(kbs):
        try:
            # 読めない原文と文書ごとの上限で減る分を見込んで、多めに取る。
            hits = query_graph(conn, kb, request.query, limit=depth * CANDIDATE_FETCH_FACTOR)
        except Exception as exc:
            # 呼び出し側は種類と回数だけを残す。どの KB のどの失敗かは、ここでしか残せない。
            logger.warning(
                "graph_query_failed",
                extra={"knowledge_base_id": kb, **oracle_error_log_fields(exc)},
            )
            error = exc
            continue
        # Graph ごとの点数は比べられないので、順位で合わせる。
        for rank, hit in enumerate(hits, 1):
            scores[hit] += 1 / (_RRF_K + rank)
    filters = {**request.filters, "knowledge_base_id": ",".join(sorted(kbs))}
    ordered = sorted(scores, key=lambda hit: (-scores[hit], hit.chunk_id))
    current = _current(conn, [hit.chunk_id for hit in ordered], filters) if ordered else {}
    # 構築の後に外した・削除した・解析し直した原文と、権限の無い原文は使わない（D-6494）。
    chunks = [
        chunk
        for hit in ordered
        if (chunk := current.get(hit.chunk_id))
        and chunk.document_id == hit.document_id
        and chunk.metadata.get("chunk_set_id") == hit.chunk_set_id
        and sha256(chunk.text.encode()).hexdigest() == hit.text_sha256
    ]
    if not chunks:
        if error:
            raise error
        return None
    if per_document:
        chunks, _ = cap_candidates_per_document(chunks, max_per_document=per_document, limit=depth)
    return GraphAnswer(filters, chunks[:depth], error)


def _current(
    conn: OracleConnectionProtocol, chunk_ids: list[str], filters: dict[str, str]
) -> dict[str, RetrievedChunk]:
    """通常の検索と同じ条件で、今読める chunk だけを ID で読む。"""
    where, binds = _oracle_retrieval_where(filters)
    # 同じ接続の文キャッシュで本文の CLOB の取得方法を混ぜると、1 件の手動選択の後に
    # 複数件の JSON を読めないことがある（#6628）。回答中と同じく常に値で受け取る。
    with read_lobs_as_values():
        rows = _fetch_all(
            conn,
            f"""SELECT {_SEARCH_HIT_COLUMNS},0 AS score {_NATIVE_SCOPE_JOINS}
            WHERE {where} AND c.chunk_id IN (SELECT x.id FROM JSON_TABLE(:graph_ids,'$[*]'
                COLUMNS (id VARCHAR2(4000) PATH '$')) x)""",
            {**binds, "graph_ids": json.dumps(chunk_ids)},
        )
    return {str(row["chunk_id"]): _retrieved_chunk_from_row(row) for row in rows}


def _originals(
    conn: OracleConnectionProtocol, result: GraphSearchResult, filters: dict[str, str]
) -> list[RetrievedChunk]:
    expected = {ref.chunk_id: ref for ref in result.evidence}
    found = _current(conn, list(expected), filters)
    for ref in result.evidence:
        chunk = found.get(ref.chunk_id)
        if (
            not chunk
            or chunk.document_id != ref.document_id
            or chunk.text != ref.text
            or chunk.metadata.get("chunk_set_id") != ref.chunk_set_id
        ):
            raise GraphSourcesChanged("Graph の原文を現在の検索条件で確認できません。")
    return [found[key] for key in expected]


async def graph_answer(
    oracle: OracleClient, request: SearchRequest, *, depth: int, per_document: int
) -> GraphAnswer | None:
    return await oracle._run_transaction(lambda conn: _read(conn, request, depth, per_document))


@dataclass(frozen=True)
class GraphHandoff:
    """Graph で指定された原文だけで回答する。ブラウザーの本文・版・所属は使わない。"""

    profile_id: str
    source_ids: tuple[str, ...]
    chunks: tuple[RetrievedChunk, ...]
    chunk_sources: dict[str, str]
    only: bool = True
    run_id: None = None
    read_window: None = None

    async def recheck(self, oracle: OracleClient, filters: Mapping[str, str]) -> None:
        other = await select_graph_sources(oracle, self.profile_id, self.source_ids, filters)
        if [(c.chunk_id, c.text) for c in other.chunks] != [
            (c.chunk_id, c.text) for c in self.chunks
        ]:
            raise HTTPException(409, "選んだ原文を確認できません。")


async def select_graph_source(
    oracle: OracleClient, profile_id: str, source_id: str, filters: Mapping[str, str]
) -> GraphHandoff:
    return await select_graph_sources(oracle, profile_id, (source_id,), filters)


async def select_graph_sources(
    oracle: OracleClient, profile_id: str, source_ids: tuple[str, ...], filters: Mapping[str, str]
) -> GraphHandoff:
    if not source_ids or len(set(source_ids)) != len(source_ids):
        raise HTTPException(422, "重複しない原文を選んでください。")

    def read(conn: OracleConnectionProtocol) -> GraphHandoff:
        if not filters.get("knowledge_base_id") or filters.keys() - _SUPPORTED:
            raise KeyError
        # 自動検索が無効でも、明示的な選択は Graph 検索と同じ範囲で使える。
        scope = get_profile_scope(conn, profile_id)
        keys = sorted(set(scope).intersection(_filter_id_values(filters["knowledge_base_id"])))
        if not keys:
            raise KeyError
        narrowed = {**filters, "knowledge_base_id": ",".join(keys)}
        graph = load_authorized_graph(conn, knowledge_base_ids=keys, filters=narrowed)
        refs = [find_source(graph, key) for key in source_ids]
        result = GraphSearchResult(strategy="browse", evidence=refs)
        chunks = _originals(conn, result, narrowed)
        return GraphHandoff(profile_id, source_ids, tuple(chunks), {r.chunk_id: r.id for r in refs})

    try:
        return await oracle._run_transaction(read)
    except (GraphSourcesChanged, KeyError, ValueError) as exc:
        raise HTTPException(
            409, "選んだ原文を確認できません。Graph 検索で選び直してください。"
        ) from exc
