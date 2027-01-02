"""公開 Graph を手掛かりに、回答の根拠に足す現在の原文を読み直す。"""

import json
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from hashlib import sha256

from app.clients.graph_authorized import AuthorizedGraph, get_profile_scope, load_authorized_graph
from app.clients.graph_query import GraphHead, GraphSource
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
from app.rag.candidate_cap import cap_candidates_per_document
from app.rag.context_page_scope import contained
from app.rag.graph_lookup import Found, find, same_build
from app.rag.graph_search import item_key
from app.schemas.graph_search import GraphEvidence
from app.schemas.search import PAGE_RANGES_FILTER_KEY, RetrievedChunk, SearchRequest

# 通常の検索の起点に無い原文を、Graph から足す件数の上限(#7742)。Graph は関係の薄い原文も返すので、
# 近い順に切る。関係をたどる段数(画面では 4 段まで)ごとに 1 件を足しても余る数にした。
# ponytail: 固定の件数。KB の大きさで足りなくなったら、検索方法の全体設定へ移す。
GRAPH_MAX_ADDED_CHUNKS = 10


class GraphSourcesChanged(RuntimeError):
    """回答の根拠に加えた後の失効。古い原文をモデル・呼び出し元に渡さない。"""


@dataclass(frozen=True)
class GraphAnswer:
    filters: dict[str, str]
    # 回答の根拠に使う原文。近い順。通常の検索の起点と同じものは、関係だけを渡すために入れる。
    chunks: list[RetrievedChunk]
    # 一部の KB だけ検索に失敗した。見つかった原文は使い、失敗は回答の記録に残す。
    error: Exception | None = None
    # モデルに渡す関係の根拠のうち、`chunks` に入らなかった原文（chunk の ID → 本文）。
    proofs: dict[str, str] = field(default_factory=dict)

    async def recheck(self, oracle: OracleClient) -> None:
        expected = {**self.proofs, **{c.chunk_id: c.text for c in self.chunks}}
        current = await oracle._run_transaction(
            lambda conn: _current(conn, list(expected), self.filters)
        )
        for chunk_id, text in expected.items():
            other = current.get(chunk_id)
            if other is None or other.text != text:
                raise GraphSourcesChanged("Graph の原文を現在の検索条件で確認できません。")


def readable(current: Mapping[str, RetrievedChunk], hit: GraphSource) -> RetrievedChunk | None:
    """構築のときと同じ原文だけを返す。外した・削除した・解析し直した原文は使わない（D-6494）。"""
    chunk = current.get(hit.chunk_id)
    if (
        chunk
        and chunk.document_id == hit.document_id
        and chunk.metadata.get("chunk_set_id") == hit.chunk_set_id
        and sha256(chunk.text.encode()).hexdigest() == hit.text_sha256
    ):
        return chunk
    return None


def graph_evidence(head: GraphHead, chunk: RetrievedChunk) -> GraphEvidence:
    """Graph 検索の画面と MCP に出す原文。"""
    elements = chunk.metadata.get("element_ids")
    version = str(chunk.metadata["chunk_set_id"])
    return GraphEvidence(
        id=item_key(
            head.knowledge_base_id, head.build_id, "s", chunk.document_id, version, chunk.chunk_id
        ),
        kb_id=head.knowledge_base_id,
        build_id=head.build_id,
        document_id=chunk.document_id,
        chunk_set_id=version,
        chunk_id=chunk.chunk_id,
        element_ids=[str(key) for key in elements] if isinstance(elements, list) else [],
        text=chunk.text,
    )


def _read(
    conn: OracleConnectionProtocol,
    request: SearchRequest,
    depth: int,
    per_document: int,
    held: Collection[str] = (),
) -> GraphAnswer | None:
    profile = request.search_answer_profile_id
    if not profile or not request.filters.get("knowledge_base_id"):
        return None
    scope = get_profile_scope(conn, profile, for_answer=True)
    kbs = set(scope).intersection(_filter_id_values(request.filters["knowledge_base_id"]))
    if request.knowledge_base_ids:
        kbs.intersection_update(request.knowledge_base_ids)

    filters = {**request.filters, "knowledge_base_id": ",".join(sorted(kbs))}

    def search() -> tuple[Found, AuthorizedGraph]:
        found = find(
            conn, sorted(kbs), request.query, limit=depth, filters=filters, entity_filters={}
        )
        if not found.relations:
            return found, AuthorizedGraph((), (), False)
        return found, load_authorized_graph(
            conn, knowledge_base_ids=sorted(found.only), only=found.only
        )

    found, graph = same_build(conn, sorted(kbs), search)
    # 関係も質問に近い順(``found.relations`` の並び)にする。
    evidence = {
        (edge.knowledge_base_id, edge.build_id, edge.item_id): edge.evidence for edge in graph.edges
    }
    edges = [
        (text, evidence[key]) for key, text in found.relations.items() if text and key in evidence
    ]
    ids = [
        *(hit.chunk_id for hit in found.sources),
        *(ref.chunk_id for _, refs in edges for ref in refs),
    ]
    current = _current(conn, list(dict.fromkeys(ids)), filters) if ids else {}
    chunks = {c.chunk_id: c for hit in found.sources if (c := readable(current, hit))}
    # 根拠の原文を、この質問の検索条件でもすべて読める関係だけを渡す。
    edges = [
        (text, refs)
        for text, refs in edges
        if all((c := current.get(ref.chunk_id)) and c.text == ref.text for ref in refs)
    ]
    for _, refs in edges:
        for ref in refs:
            chunks.setdefault(ref.chunk_id, current[ref.chunk_id])
    # 頁の範囲を選んだ質問では、範囲に全部入る原文だけを使う(通常の検索と同じ)。
    pages = filters.get(PAGE_RANGES_FILTER_KEY, "")
    chunks = {k: c for k, c in chunks.items() if contained(c.document_id, c.metadata, pages)}
    if not chunks:
        if found.error:
            raise found.error
        return None
    # 見つかった関係の根拠になる原文を先にし、その中は Graph の近い順(#7742)。
    backed = {ref.chunk_id for _, refs in edges for ref in refs}
    ordered = sorted(chunks.values(), key=lambda chunk: chunk.chunk_id not in backed)
    added = [chunk for chunk in ordered if chunk.chunk_id not in held]
    if per_document:
        added, _ = cap_candidates_per_document(
            added, max_per_document=per_document, limit=GRAPH_MAX_ADDED_CHUNKS
        )
    wanted = {chunk.chunk_id for chunk in added[:GRAPH_MAX_ADDED_CHUNKS]}.union(held)
    kept = {chunk.chunk_id: chunk for chunk in ordered if chunk.chunk_id in wanted}
    relations: dict[str, list[str]] = defaultdict(list)
    proofs: dict[str, str] = {}
    for text, refs in edges:
        for ref in refs:
            if ref.chunk_id in kept and text not in relations[ref.chunk_id]:
                relations[ref.chunk_id].append(text)
                proofs.update((r.chunk_id, r.text) for r in refs)
    hits = [
        chunk.model_copy(update={"metadata": {**chunk.metadata, "graph_relations": texts}})
        if (texts := relations.get(key))
        else chunk
        for key, chunk in kept.items()
    ]
    return GraphAnswer(filters, hits, found.error, proofs)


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


async def graph_answer(
    oracle: OracleClient,
    request: SearchRequest,
    *,
    depth: int,
    per_document: int,
    held: Collection[str] = (),
) -> GraphAnswer | None:
    """Graph で見つけた原文。``held`` (通常の検索の起点)は件数の上限に数えない。"""
    return await oracle._run_transaction(
        lambda conn: _read(conn, request, depth, per_document, held)
    )
