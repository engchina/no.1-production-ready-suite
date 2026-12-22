"""現在の利用者に見えている公開版と、同じ版の修正待ちの記録を調べる。"""

from collections import Counter
from dataclasses import dataclass, field
from time import monotonic
from typing import get_args

from pr_backend_core.api import OffsetParams, paginate_slice

from app.clients.graph_authorized import MAX_EVIDENCE_ROWS, _Budget, _head, _read
from app.clients.graph_governance import changes_for_graph
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_rematch import review_ids as _review_ids
from app.rag.graph_search import SearchLimits, _id, _Index, _normalize
from app.rag.graph_similar_names import similar_names
from app.schemas.graph_quality import (
    Category,
    Metric,
    QualityItem,
    QualityPage,
    SimilarName,
    SourcePage,
    Unavailable,
)
from app.schemas.graph_search import GraphEdge, GraphNode, GraphSearchRequest


@dataclass
class _View:
    build: str | None
    reason: Unavailable | None = None
    index: _Index = field(default_factory=_Index)
    pending_reason: Unavailable | None = None
    pending: list[str] = field(default_factory=list)
    original: _Index = field(default_factory=_Index)
    awaiting: dict[str, QualityItem] = field(default_factory=dict)

    def locate(self, key: str) -> tuple[_Index, GraphNode | GraphEdge]:
        # 非表示・統合された項目は確認待ちの修正がある場合だけ元の項目を参照する。
        index = self.index
        if key not in index.nodes and key not in index.edges:
            if key not in self.pending:
                raise KeyError
            index = self.original
        return index, index.nodes[key] if key.startswith("n_") else index.edges[key]

    def describe(self, key: str) -> QualityItem:
        if key in self.awaiting:
            return self.awaiting[key]
        index, item = self.locate(key)
        label = (
            item.label
            if isinstance(item, GraphNode)
            else (" → " if item.directed else " ↔ ").join(
                (index.nodes[item.source].label, index.nodes[item.target].label)
            )
        )
        return QualityItem(
            directed=True if isinstance(item, GraphNode) else item.directed,
            item_id=key,
            kind="node" if isinstance(item, GraphNode) else "edge",
            label=label,
            type_name=item.type_name,
            evidence_count=len(item.evidence_ids),
        )

    def categories(self) -> dict[Category, list[str]]:
        nodes, edges = self.index.nodes, self.index.edges
        names = {k: _normalize(n.label) for k, n in nodes.items()}
        counts = Counter(names.values())
        return {
            "nodes": list(nodes),
            "edges": list(edges),
            "duplicates": sorted(
                (k for k, v in names.items() if v and counts[v] > 1), key=names.__getitem__
            ),
            "isolated": [k for k in nodes if not self.index.adjacent.get(k)],
            "unclassified_nodes": [k for k, n in nodes.items() if not n.type_id],
            "unclassified_edges": [k for k, e in edges.items() if not e.type_id],
            "pending": self.pending,
        }


def _view(jobs: GraphJobs) -> _View:
    if not jobs.active:
        raise KeyError
    head = _head(jobs.conn, jobs.kb_id)
    if not head:
        return _View(None, "NO_PUBLICATION")
    build = str(head["build_id"])
    view = _View(build)
    request = GraphSearchRequest(kb_ids=[jobs.kb_id])
    try:
        for original, index in ((False, view.index), (True, view.original)):
            budget = _Budget(MAX_EVIDENCE_ROWS)
            graph = _read(jobs.conn, jobs.kb_id, {}, budget, original=original)
            if graph.partial or any(n.build_id != build for n in graph.nodes):
                return _View(build, "UNVERIFIABLE")
            if budget.remaining <= 0:
                return _View(build, "LIMIT")
            index.load(graph, request, monotonic() + SearchLimits().seconds)
            if original:
                names = {n.item_id: n.title for n in graph.nodes}
                for edge in graph.edges:
                    if edge.requires_proof:
                        key = _id(edge, "e", edge.item_id)
                        view.awaiting[key] = QualityItem(
                            item_id=key,
                            kind="edge",
                            directed=edge.directed,
                            label=(" → " if edge.directed else " ↔ ").join(
                                (names[edge.source_id], names[edge.target_id])
                            ),
                            type_name=edge.type_name,
                            evidence_count=0,
                        )
                edits = changes_for_graph(jobs, graph, partial=False)
                view.pending = [item.item_id for item in edits.items if item.has_draft]
    except TimeoutError:
        return _View(build, "LIMIT")
    except ValueError:
        return _View(build, "UNVERIFIABLE")
    # 集計中に資料の所属や版が変わったとき、先に読んだ出典を表示しない。
    if not (
        view.index.nodes.keys() <= view.original.nodes.keys()
        and view.index.edges.keys() <= view.original.edges.keys()
        and all(
            view.original.evidence.get(key) == evidence
            for key, evidence in view.index.evidence.items()
        )
    ):
        raise BuildConflict
    if head["generation"] != 1:
        try:
            keys = _review_ids(jobs)
            visible = view.original.nodes.keys() | view.original.edges.keys()
            view.pending.extend(sorted((keys & visible) - set(view.pending)))
        except BuildConflict:
            view.pending.clear()
            view.pending_reason = "UNVERIFIABLE"
    current = _head(jobs.conn, jobs.kb_id)
    if not current or current["build_id"] != build or current["edit_count"] != head["edit_count"]:
        raise BuildConflict
    return view


def quality(jobs: GraphJobs, category: Category, paging: OffsetParams) -> QualityPage:
    view = _view(jobs)
    groups = view.categories()
    nodes = view.index.nodes
    names = {key: _normalize(node.label) for key, node in nodes.items()}
    peers = similar_names(names)
    groups["similar_names"] = sorted(peers or {}, key=lambda k: (names[k], k))
    metrics = []
    for key in get_args(Category):
        # 出典の欠落と閲覧権限の不足を区別するために未認可の総数を使わない。
        reason = view.reason or ("UNVERIFIABLE" if key == "missing_evidence" else None)
        if key == "similar_names" and peers is None:
            reason = reason or "LIMIT"
        if key == "pending":
            reason = reason or view.pending_reason
        metrics.append(
            Metric(category=key, count=None if reason else len(groups[key]), reason=reason)
        )
    page = paginate_slice([view.describe(k) for k in groups.get(category, [])], paging)
    if category == "similar_names" and peers:
        for item in page.items:
            other = nodes[peers[item.item_id]]
            item.similar_to = SimilarName(
                item_id=other.id, label=other.label, type_name=other.type_name
            )
    return QualityPage(build_id=view.build, metrics=metrics, category=category, **page.model_dump())


def sources(jobs: GraphJobs, item_id: str, paging: OffsetParams) -> SourcePage:
    view = _view(jobs)
    if view.reason in ("LIMIT", "UNVERIFIABLE"):
        raise BuildConflict
    if item_id in view.awaiting and item_id in view.pending:
        return SourcePage(build_id=view.build, **paginate_slice([], paging).model_dump())
    index, item = view.locate(item_id)
    page = paginate_slice([index.evidence[key] for key in item.evidence_ids], paging)
    return SourcePage(build_id=item.build_id, **page.model_dump())
