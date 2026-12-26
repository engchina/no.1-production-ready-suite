"""履歴に原文を複製せず、現在も一致する項目だけから検索時の結果を復元する。"""

import json
from hashlib import sha256
from time import monotonic
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.rag.graph_search import AuthorizedGraph, SearchLimits, _Index
from app.schemas.graph_search import GraphEdge, GraphPath, GraphSearchRequest, GraphSearchResult

# 1 件の履歴に残す実体と関係の数。超えた検索は、件数だけを残して見直しの対象にしない。
_MAX_ITEMS = 2000

# 廃止した項目（#7174・#7184）。以前の実行履歴の指紋と照合できるように、当時の既定値で計算する。
_RETIRED_EDGE = {
    "directed": True,
    "manual": False,
    "same_identity": False,
    "peer_kb_id": None,
    "peer_build_id": None,
}


class GraphProof(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1]
    selected: list[str] | None
    items: dict[str, str] = Field(min_length=1, max_length=_MAX_ITEMS)
    paths: list[GraphPath] = Field(max_length=100)
    # 実体の根拠のうち、検索したときに読めたもの。無い記録は、以前の版が残したもの。
    evidence: list[str] | None = None

    def select(self, current: list[str]) -> list[str]:
        if self.selected is None:
            return current
        wanted = set(self.selected)
        keys = [key for key in current if _digest(key) in wanted]
        if not keys or len(keys) != len(wanted):
            raise KeyError
        return keys


def _digest(key: str) -> str:
    return sha256(key.encode()).hexdigest()


def _mark(key: str) -> str:
    """根拠の ID の短い印。記録を大きくしない。"""
    return _digest(key)[:16]


def _fingerprints(result: GraphSearchResult) -> dict[str, str]:
    evidence = {ref.id: _digest(ref.model_dump_json()) for ref in result.evidence}
    hashes = {}
    for item in (*result.nodes, *result.edges):
        # 順位と表示色は、同じ内容でも変わるので照合しない。
        encoded = json.dumps(
            [
                item.model_dump(exclude={"ranks", "color_role"})
                | (_RETIRED_EDGE if isinstance(item, GraphEdge) else {}),
                [evidence[key] for key in item.evidence_ids],
            ],
            sort_keys=True,
        )
        hashes[item.id] = _digest(encoded)
    return hashes


def capture(result: GraphSearchResult, kb_ids: list[str] | None = None) -> dict[str, object] | None:
    if not 0 < len(result.nodes) + len(result.edges) <= _MAX_ITEMS:
        return None
    # ノードと関係の ID は KB と構築版を含むダイジェスト。帳票用の順位は含めない。
    return GraphProof(
        version=1,
        selected=sorted({_digest(key) for key in kb_ids}) if kb_ids is not None else None,
        items=_fingerprints(result),
        paths=result.paths,
        evidence=sorted({_mark(key) for node in result.nodes for key in node.evidence_ids}),
    ).model_dump()


def parse(raw: object) -> GraphProof:
    try:
        return GraphProof.model_validate(raw)
    except ValueError as exc:
        raise KeyError from exc


def _select(graph: AuthorizedGraph, proof: GraphProof) -> GraphSearchResult:
    """今の権限で読み直した Graph から、記録と同じ内容の項目だけを組み直す。

    検索した後に読めるようになった根拠は、実体から外して照合する（D-7225）。読めなくなった根拠が
    あれば、記録と合わない。
    """
    items = proof.items
    index = _Index()
    try:
        index.load(graph, GraphSearchRequest(), monotonic() + SearchLimits().seconds)
    except ValueError as exc:
        raise KeyError from exc
    edges = [edge for key, edge in index.edges.items() if key in items]
    if any(edge.source not in items or edge.target not in items for edge in edges):
        raise KeyError
    nodes = [node for key, node in index.nodes.items() if key in items]
    if proof.evidence is not None:
        known = set(proof.evidence)
        nodes = [
            node.model_copy(
                update={"evidence_ids": [key for key in node.evidence_ids if _mark(key) in known]}
            )
            for node in nodes
        ]
    refs = dict.fromkeys(key for item in (*nodes, *edges) for key in item.evidence_ids)
    result = GraphSearchResult(
        nodes=nodes,
        edges=edges,
        evidence=[index.evidence[key] for key in refs],
        strategy="browse",
        partial=graph.partial,
        truncated=graph.truncated,
    )
    if _fingerprints(result) != items:
        raise KeyError
    return result


def restore(graph: AuthorizedGraph, raw: object) -> GraphSearchResult:
    proof = parse(raw)
    result = _select(graph, proof)
    links = {e.id: {e.source, e.target} for e in result.edges}
    for path in proof.paths:
        if not 1 <= len(path.edges) <= 4 or len(path.nodes) != len(path.edges) + 1:
            raise KeyError
        for i, key in enumerate(path.edges):
            if links.get(key) != {path.nodes[i], path.nodes[i + 1]}:
                raise KeyError
    result.paths = proof.paths
    return result
