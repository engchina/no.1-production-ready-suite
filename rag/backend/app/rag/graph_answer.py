"""公開 Graph を手掛かりに、回答の候補となる現在の原文を読み直す。"""

import json
from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256

from fastapi import HTTPException

from app.clients.graph_authorized import get_profile_scope, load_authorized_graph
from app.clients.oracle import (
    _NATIVE_SCOPE_JOINS,
    _SEARCH_HIT_COLUMNS,
    OracleClient,
    OracleConnectionProtocol,
    _fetch_all,
    _filter_id_values,
    _oracle_retrieval_where,
    _retrieved_chunk_from_row,
)
from app.clients.oracle_read_stats import read_lobs_as_values
from app.rag.candidate_cap import candidate_fetch_limit, cap_candidates_per_document
from app.rag.graph_search import find_source, search_graph
from app.schemas.graph_search import GraphSearchRequest, GraphSearchResult
from app.schemas.search import RetrievedChunk, SearchRequest

# 中間点の読取にも適用できる条件だけで探索する。頁・文書などの指定時は通常検索に任せる。
_SUPPORTED = {"knowledge_base_id", "as_of", "large_category", "middle_category", "small_category"}


class GraphSourcesChanged(RuntimeError):
    """回答候補に加えた後の失効。古い原文をモデル・呼び出し元に渡さない。"""


@dataclass(frozen=True)
class GraphAnswer:
    request: SearchRequest
    depth: int
    per_document: int
    fingerprint: str
    chunks: list[RetrievedChunk]
    source_ids: dict[str, str]

    async def recheck(self, oracle: OracleClient) -> None:
        current = await graph_answer(
            oracle, self.request, depth=self.depth, per_document=self.per_document
        )
        if current is None or current.fingerprint != self.fingerprint:
            raise GraphSourcesChanged("Graph の経路または原文を確認できません。")


def _read(
    conn: OracleConnectionProtocol, request: SearchRequest, depth: int, per_document: int
) -> GraphAnswer | None:
    profile = request.search_answer_profile_id
    if (
        not profile
        or not request.filters.get("knowledge_base_id")
        or request.filters.keys() - _SUPPORTED
    ):
        return None
    scope = get_profile_scope(conn, profile, for_answer=True)
    kbs = set(scope).intersection(_filter_id_values(request.filters["knowledge_base_id"]))
    if request.knowledge_base_ids:
        kbs.intersection_update(request.knowledge_base_ids)
    if not kbs:
        return None
    filters = {**request.filters, "knowledge_base_id": ",".join(sorted(kbs))}
    graph = load_authorized_graph(conn, knowledge_base_ids=sorted(kbs), filters=filters)
    fetch = candidate_fetch_limit(depth, per_document)
    result = search_graph(
        graph,
        GraphSearchRequest(
            question=request.query, kb_ids=sorted(kbs), limit=min(fetch, 100), strategy="keyword"
        ),
    )
    if not result.evidence:
        return None
    chunks = _originals(conn, result, filters)
    if per_document:
        chunks, _ = cap_candidates_per_document(
            chunks[:fetch], max_per_document=per_document, limit=depth
        )
    chunks = chunks[:depth]
    # 起点や中間の経路が失効した場合も止める。表示色の変更は判定に含めない。
    proof = [
        [(n.id, n.evidence_ids) for n in result.nodes],
        [(e.id, e.source, e.target, e.evidence_ids) for e in result.edges],
        [ref.model_dump() for ref in result.evidence],
    ]
    fingerprint = sha256(json.dumps(proof, ensure_ascii=False).encode()).hexdigest()
    return GraphAnswer(
        request,
        depth,
        per_document,
        fingerprint,
        chunks,
        {ref.chunk_id: ref.id for ref in result.evidence},
    )


def _originals(
    conn: OracleConnectionProtocol, result: GraphSearchResult, filters: dict[str, str]
) -> list[RetrievedChunk]:
    expected = {ref.chunk_id: ref for ref in result.evidence}
    where, binds = _oracle_retrieval_where(filters)
    # 同じ接続の文キャッシュで本文の CLOB の取得方法を混ぜると、1 件の手動選択の後に
    # 複数件の JSON を読めないことがある（#6628）。回答中と同じく常に値で受け取る。
    with read_lobs_as_values():
        rows = _fetch_all(
            conn,
            f"""SELECT {_SEARCH_HIT_COLUMNS},0 AS score {_NATIVE_SCOPE_JOINS}
            WHERE {where} AND c.chunk_id IN (SELECT x.id FROM JSON_TABLE(:graph_ids,'$[*]'
                COLUMNS (id VARCHAR2(4000) PATH '$')) x)""",
            {**binds, "graph_ids": json.dumps(list(expected))},
        )
    found = {str(row["chunk_id"]): _retrieved_chunk_from_row(row) for row in rows}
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
