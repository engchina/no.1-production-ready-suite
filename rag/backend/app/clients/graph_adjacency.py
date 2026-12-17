"""認可済みの両端と関係の組を公開表または共有プロパティ・グラフで照合する。"""

import json
from collections import defaultdict
from dataclasses import replace
from typing import Literal

from app.clients.graph_authorized import AuthorizedGraph
from app.clients.oracle import OracleConnectionProtocol, _fetch_all, _fetch_one

_TABLE = """
SELECT knowledge_base_id AS kb, build_id AS ver, edge_id AS eid,
       source_id AS src, target_id AS dst
  FROM rag_kb_graph_edges
"""
_GRAPH = """
SELECT * FROM GRAPH_TABLE (
    rag_published_graph
    MATCH (a IS rag_entity)-[r IS rag_relation]->(b IS rag_entity)
    WHERE a.knowledge_base_id = r.knowledge_base_id AND a.build_id = r.build_id
      AND b.knowledge_base_id = r.knowledge_base_id AND b.build_id = r.build_id
    COLUMNS (r.knowledge_base_id AS kb, r.build_id AS ver, r.edge_id AS eid,
             a.node_id AS src, b.node_id AS dst)
)
"""
_ALLOWED = """
SELECT g.eid, g.src, g.dst FROM ({source}) g
JOIN JSON_TABLE(:allowed, '$[*]' ERROR ON ERROR
 COLUMNS (eid NUMBER PATH '$[0]', src NUMBER PATH '$[1]', dst NUMBER PATH '$[2]')) x
ON g.eid=x.eid AND g.src=x.src AND g.dst=x.dst
WHERE g.kb=:kb AND g.ver=:ver
"""


def pgq_available(conn: OracleConnectionProtocol) -> bool:
    return bool(
        _fetch_one(
            conn,
            "SELECT 1 AS ok FROM user_property_graphs WHERE graph_name='RAG_PUBLISHED_GRAPH'",
            {},
        )
    )


def adjacency(
    conn: OracleConnectionProtocol, graph: AuthorizedGraph, method: Literal["sql", "pgq"]
) -> AuthorizedGraph:
    # 許可した一段だけをデータベースから取得し、複数段は同じ範囲の中でたどる。
    nodes = {(n.knowledge_base_id, n.build_id, n.item_id) for n in graph.nodes if n.evidence}
    grouped: dict[tuple[str, str], set[tuple[int, int, int]]] = defaultdict(set)
    for edge in graph.edges:
        key = (edge.knowledge_base_id, edge.build_id)
        if edge.evidence and (*key, edge.source_id) in nodes and (*key, edge.target_id) in nodes:
            grouped[key].add((edge.item_id, edge.source_id, edge.target_id))
    sql = _ALLOWED.format(source=_GRAPH if method == "pgq" else _TABLE)
    allowed: set[tuple[str, str, int, int, int]] = set()
    for (kb, version), triples in grouped.items():
        rows = _fetch_all(
            conn, sql, {"kb": kb, "ver": version, "allowed": json.dumps(sorted(triples))}
        )
        found = {(row["eid"], row["src"], row["dst"]) for row in rows}
        if found != triples or len(rows) != len(triples):
            raise KeyError
        allowed.update((kb, version, *edge) for edge in triples)
    edges = tuple(
        e
        for e in graph.edges
        if (e.knowledge_base_id, e.build_id, e.item_id, e.source_id, e.target_id) in allowed
    )
    return replace(graph, edges=edges)
