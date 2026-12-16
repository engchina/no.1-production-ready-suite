"""公開時に対応付けた実体と関係を、閲覧権限の確認後に同じベクトル空間で探す。"""

import json
import math
import re
from array import array
from collections.abc import Sequence
from dataclasses import dataclass

from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph
from app.clients.oracle import OracleConnectionProtocol, _fetch_all, _fetch_one, _int_value
from app.rag.graph_search import VectorRanking, _id


@dataclass(frozen=True)
class VectorSource:
    kb: str
    version: str
    name: str


def sources(
    conn: OracleConnectionProtocol, graph: AuthorizedGraph, model: str
) -> tuple[VectorSource, ...]:
    if not model or not graph.nodes or graph.partial:
        return ()
    result = []
    for kb, version in sorted({(n.knowledge_base_id, n.build_id) for n in graph.nodes}):
        row = _fetch_one(
            conn,
            """SELECT b.graph_name
        FROM rag_kb_graph_builds b JOIN rag_kb_graph_heads h
          ON b.knowledge_base_id=h.knowledge_base_id AND b.build_id=h.build_id
        WHERE h.knowledge_base_id=:kb AND h.build_id=:ver AND b.state='PUBLISHED'
          AND JSON_VALUE(b.usage_json,'$.embedding_model')=:model
          AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_builds other
            WHERE other.graph_name=b.graph_name AND (other.knowledge_base_id<>b.knowledge_base_id
              OR other.build_id<>b.build_id))""",
            {"kb": kb, "ver": version, "model": model},
        )
        if not row or not re.fullmatch(r"RAG_G_[0-9A-F]{20}", str(row["graph_name"])):
            return ()
        result.append(VectorSource(kb, version, str(row["graph_name"])))
    return tuple(result)


def ranks(
    conn: OracleConnectionProtocol,
    graph: AuthorizedGraph,
    targets: tuple[VectorSource, ...],
    vector: Sequence[float],
    *,
    dimension: int,
    minimum: float,
    limit: int,
    weights: tuple[float, float],
    k: int,
) -> VectorRanking:
    if len(vector) != dimension or not all(map(math.isfinite, vector)) or not any(vector):
        raise ValueError
    # 同一の版の許可済み ID だけに距離を計算する。別の KB の同じ番号を含めない。
    hits: dict[str, float] = {}
    edges: dict[str, float] = {}
    for target in targets:
        if not re.fullmatch(r"RAG_G_[0-9A-F]{20}", target.name):
            raise ValueError
        for label, field, items in (
            ("ENT", "entity", graph.nodes),
            ("REL", "relationship", graph.edges),
        ):
            allowed = {
                item.item_id: item
                for item in items
                if item.knowledge_base_id == target.kb
                and item.build_id == target.version
                and item.evidence
                and not (isinstance(item, AuthorizedEdge) and item.manual)
            }
            if not allowed:
                continue
            rows = _fetch_all(
                conn,
                f"""
                SELECT v.{field}_id AS item_id,
                    VECTOR_DIMENSION_COUNT(v.{field}_embedding) AS dimensions,
                    CASE WHEN VECTOR_DIMENSION_COUNT(v.{field}_embedding)=:dim
                        THEN VECTOR_DISTANCE(v.{field}_embedding,:question,COSINE) END AS distance
                FROM "AI$GRAPH${label}_{target.name}" v
                JOIN JSON_TABLE(:allowed,'$[*]' ERROR ON ERROR
                  COLUMNS (id NUMBER PATH '$')) a ON a.id=v.{field}_id
            """,
                {
                    "dim": dimension,
                    "question": array("f", vector),
                    "allowed": json.dumps(sorted(allowed)),
                },
            )
            if len(rows) != len(allowed) or {_int_value(row["item_id"]) for row in rows} != set(
                allowed
            ):
                raise ValueError
            for row in rows:
                if _int_value(row["dimensions"]) != dimension or row["distance"] is None:
                    raise ValueError
                distance = float(str(row["distance"]))
                if not math.isfinite(distance):
                    raise ValueError
                if 1 - distance < minimum:
                    continue
                item = allowed[_int_value(row["item_id"])]
                key = _id(item, "n" if label == "ENT" else "e", item.item_id)
                (hits if label == "ENT" else edges)[key] = distance

    def ordered(values: dict[str, float]) -> dict[str, int]:
        return {
            key: i
            for i, key in enumerate(sorted(values, key=lambda key: (values[key], key))[:limit], 1)
        }

    return VectorRanking(ordered(hits), ordered(edges), weights, k)
