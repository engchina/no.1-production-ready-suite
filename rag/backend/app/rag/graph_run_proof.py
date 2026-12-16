"""履歴に原文を複製せず、現在も一致する項目だけから検索時の経路を復元する。"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.rag.graph_export import ExportChanged, ExportScope, fingerprints, select_export
from app.rag.graph_search import AuthorizedGraph
from app.schemas.graph_search import GraphPath, GraphSearchResult


class GraphProof(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1]
    items: dict[str, str] = Field(min_length=1, max_length=200)
    paths: list[GraphPath] = Field(max_length=100)


def capture(result: GraphSearchResult) -> dict[str, object] | None:
    if not result.nodes:
        return None
    # ノードと関係の ID は KB と構築版を含むダイジェスト。帳票用の順位は含めない。
    return GraphProof(
        version=1, items=fingerprints(result, include_color=False), paths=result.paths
    ).model_dump()


def restore(graph: AuthorizedGraph, raw: object) -> GraphSearchResult:
    try:
        proof = GraphProof.model_validate(raw)
        scope = ExportScope(format="json", items=proof.items)
        result = select_export(graph, scope, include_color=False)
    except (ValueError, ExportChanged, TimeoutError) as exc:
        raise KeyError from exc
    links = {e.id: {e.source, e.target} for e in result.edges}
    for path in proof.paths:
        if not 1 <= len(path.edges) <= 4 or len(path.nodes) != len(path.edges) + 1:
            raise KeyError
        for i, key in enumerate(path.edges):
            if links.get(key) != {path.nodes[i], path.nodes[i + 1]}:
                raise KeyError
    result.paths = proof.paths
    return result
