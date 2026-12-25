"""再認可した項目と原文から出力対象を組み直す。表示時のデータは受け取らない。"""

import hashlib
import json
from time import monotonic
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.rag.graph_search import AuthorizedGraph, SearchLimits, _Index
from app.schemas.graph_search import GraphEdge, GraphSearchRequest, GraphSearchResult

_Id = Annotated[str, StringConstraints(pattern=r"^[ne]_[0-9a-f]{64}$")]
_Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class ExportScope(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    profile_id: str | None = Field(default=None, min_length=1, max_length=128)
    kb_ids: list[Annotated[str, Field(min_length=1, max_length=128)]] | None = Field(
        default=None, min_length=1, max_length=200
    )
    format: Literal["json", "csv", "png"]
    items: dict[_Id, _Digest] = Field(min_length=1, max_length=1800)


# 廃止した項目（#7174）。以前の実行履歴の指紋と照合できるように、当時の既定値で計算する。
_RETIRED_EDGE = {
    "manual": False,
    "same_identity": False,
    "peer_kb_id": None,
    "peer_build_id": None,
}


class ExportChanged(Exception):
    pass


def fingerprints(result: GraphSearchResult, *, include_color: bool = True) -> dict[str, str]:
    evidence = {
        ref.id: hashlib.sha256(ref.model_dump_json().encode()).hexdigest()
        for ref in result.evidence
    }
    # 履歴に表示色を保存しない。出力では画面に表示した色も照合する。
    excluded = {"ranks"}
    if not include_color:
        excluded.add("color_role")
    hashes = {}
    for item in (*result.nodes, *result.edges):
        encoded = json.dumps(
            [
                item.model_dump(exclude=excluded)
                | (_RETIRED_EDGE if isinstance(item, GraphEdge) else {}),
                [evidence[key] for key in item.evidence_ids],
            ],
            sort_keys=True,
        )
        hashes[item.id] = hashlib.sha256(encoded.encode()).hexdigest()
    return hashes


def select_export(
    graph: AuthorizedGraph, scope: ExportScope, *, include_color: bool = True
) -> GraphSearchResult:
    index = _Index()
    index.load(graph, GraphSearchRequest(kb_ids=scope.kb_ids), monotonic() + SearchLimits().seconds)
    nodes = [item for key, item in index.nodes.items() if key in scope.items]
    edges = [link for key, link in index.edges.items() if key in scope.items]
    if not nodes or len(nodes) > 300 or len(nodes) + len(edges) != len(scope.items):
        raise ExportChanged
    if any(e.source not in scope.items or e.target not in scope.items for e in edges):
        raise ExportChanged
    refs = dict.fromkeys(key for item in (*nodes, *edges) for key in item.evidence_ids)
    if len(refs) > 2000:
        raise ExportChanged
    result = GraphSearchResult(
        nodes=nodes,
        edges=edges,
        evidence=[index.evidence[key] for key in refs],
        strategy="browse",
        partial=graph.partial,
    )
    if fingerprints(result, include_color=include_color) != scope.items:
        raise ExportChanged
    return result
