"""その要求で認可した部分グラフだけを検索する。識別子は権限の代用にしない。"""

import hashlib
import json
from collections import defaultdict, deque
from collections.abc import Sequence
from dataclasses import dataclass, field
from time import monotonic
from typing import Protocol

from app.schemas.graph_search import (
    GraphEdge,
    GraphEvidence,
    GraphNode,
    GraphPath,
    GraphSearchRequest,
    GraphSearchResult,
    GraphStop,
    Operation,
)


class Evidence(Protocol):
    @property
    def document_id(self) -> str: ...
    @property
    def chunk_set_id(self) -> str: ...
    @property
    def chunk_id(self) -> str: ...
    @property
    def text(self) -> str: ...
    @property
    def element_ids(self) -> tuple[str, ...]: ...


class Item(Protocol):
    @property
    def knowledge_base_id(self) -> str: ...
    @property
    def knowledge_base_name(self) -> str: ...
    @property
    def build_id(self) -> str: ...
    @property
    def item_id(self) -> int: ...
    @property
    def type_id(self) -> str | None: ...
    @property
    def type_name(self) -> str | None: ...
    @property
    def evidence(self) -> Sequence[Evidence]: ...


class Node(Item, Protocol):
    @property
    def title(self) -> str: ...
    @property
    def color_role(self) -> str: ...


class Edge(Item, Protocol):
    @property
    def source_id(self) -> int: ...
    @property
    def target_id(self) -> int: ...


class AuthorizedGraph(Protocol):
    @property
    def nodes(self) -> Sequence[Node]: ...
    @property
    def edges(self) -> Sequence[Edge]: ...
    @property
    def partial(self) -> bool: ...
    @property
    def truncated(self) -> bool: ...


@dataclass(frozen=True)
class SearchLimits:
    fanout: int = 50
    visits: int = 2000
    seconds: float = 2.0
    evidence: int = 200
    # 関係と経路の数。無ければエンティティと同じ数。
    edges: int | None = None
    paths: int | None = None


def item_key(knowledge_base_id: str, build_id: str, kind: str, *keys: object) -> str:
    data = json.dumps([knowledge_base_id, build_id, kind, *keys], separators=(",", ":"))
    return kind + "_" + hashlib.sha256(data.encode()).hexdigest()


def _id(item: Item, kind: str, *keys: object) -> str:
    return item_key(item.knowledge_base_id, item.build_id, kind, *keys)


@dataclass
class _Index:
    nodes: dict[str, GraphNode] = field(default_factory=dict)
    edges: dict[str, GraphEdge] = field(default_factory=dict)
    evidence: dict[str, GraphEvidence] = field(default_factory=dict)
    adjacent: dict[str, list[tuple[str, str]]] = field(default_factory=lambda: defaultdict(list))

    def _refs(self, item: Item) -> list[str]:
        keys: dict[str, None] = {}
        for ref in item.evidence:
            key = _id(item, "s", ref.document_id, ref.chunk_set_id, ref.chunk_id)
            data = GraphEvidence(
                id=key,
                kb_id=item.knowledge_base_id,
                build_id=item.build_id,
                document_id=ref.document_id,
                chunk_set_id=ref.chunk_set_id,
                chunk_id=ref.chunk_id,
                text=ref.text,
                element_ids=list(ref.element_ids),
            )
            if self.evidence.setdefault(key, data) != data:
                raise ValueError("原文の版が一致しません。")
            keys[key] = None
        return list(keys)

    def load(
        self,
        graph: AuthorizedGraph,
        request: GraphSearchRequest,
        deadline: float,
    ) -> None:
        versions: dict[str, str] = {}
        allowed = set(request.kb_ids) if request.kb_ids is not None else None

        def include(item: Item) -> bool:
            if monotonic() >= deadline:
                raise TimeoutError
            kb = item.knowledge_base_id
            if (allowed is not None and kb not in allowed) or not item.evidence:
                return False
            if versions.setdefault(kb, item.build_id) != item.build_id:
                raise ValueError("同じナレッジベースの異なる版を混在させることはできません。")
            return True

        for node in graph.nodes:
            if not include(node):
                continue
            key = _id(node, "n", node.item_id)
            if key in self.nodes:
                raise ValueError("実体の識別子が重複しています。")
            self.nodes[key] = GraphNode.model_validate(
                dict(
                    id=key,
                    kb_id=node.knowledge_base_id,
                    kb_name=node.knowledge_base_name,
                    build_id=node.build_id,
                    label=node.title,
                    type_id=node.type_id,
                    type_name=node.type_name,
                    color_role=node.color_role,
                    ranks={},
                    evidence_ids=self._refs(node),
                )
            )
        for edge in graph.edges:
            if not include(edge):
                continue
            source, target = _id(edge, "n", edge.source_id), _id(edge, "n", edge.target_id)
            if source not in self.nodes or target not in self.nodes:
                continue
            key = _id(edge, "e", edge.item_id)
            if key in self.edges:
                raise ValueError("関係の識別子が重複しています。")
            self.edges[key] = GraphEdge(
                id=key,
                kb_id=edge.knowledge_base_id,
                kb_name=edge.knowledge_base_name,
                build_id=edge.build_id,
                source=source,
                target=target,
                type_id=edge.type_id,
                type_name=edge.type_name,
                evidence_ids=self._refs(edge),
            )
            # 自己ループは一度だけ数える。
            if request.direction != "in":
                self.adjacent[source].append((target, key))
            if request.direction != "out" and (source != target or request.direction == "in"):
                self.adjacent[target].append((source, key))
        for links in self.adjacent.values():
            links.sort()

    def seeds(self, req: GraphSearchRequest, operation: Operation) -> list[str]:
        if operation != "search":
            start = req.node_id if operation == "neighbors" else req.source_id
            if operation == "paths" and req.target_id not in self.nodes:
                return []
            return [start] if start and start in self.nodes else []
        return sorted(self.nodes, key=lambda k: (-len(self.adjacent.get(k, ())), k))

    def neighbors(self, start: str, hops: int) -> int:
        """件数で切る前の、`hops` 段までにある隣の数。"""
        seen = here = {start}
        for _ in range(hops):
            here = {target for key in here for target, _ in self.adjacent.get(key, ())} - seen
            seen = seen | here
        return len(seen) - 1


@dataclass
class _Selection:
    nodes: dict[str, GraphNode] = field(default_factory=dict)
    edges: dict[str, GraphEdge] = field(default_factory=dict)
    evidence: dict[str, GraphEvidence] = field(default_factory=dict)

    def add(
        self,
        index: _Index,
        path: GraphPath,
        limit: int,
        limits: SearchLimits,
        stops: set[GraphStop],
    ) -> bool:
        # 経路・端点・根拠が一緒に収まる場合だけ採用する。
        nodes = {key: index.nodes[key] for key in path.nodes}
        edges = {key: index.edges[key] for key in path.edges}
        refs = {
            ref: index.evidence[ref]
            for item in (*nodes.values(), *edges.values())
            for ref in item.evidence_ids
        }
        exceeded: set[GraphStop] = set()
        if len(self.nodes) + len(nodes.keys() - self.nodes.keys()) > limit:
            exceeded.add("nodes")
        if len(self.edges) + len(edges.keys() - self.edges.keys()) > (limits.edges or limit):
            exceeded.add("edges")
        if len(self.evidence) + len(refs.keys() - self.evidence.keys()) > limits.evidence:
            exceeded.add("evidence")
        if exceeded:
            stops.update(exceeded)
            return False
        self.nodes.update(nodes)
        self.edges.update(edges)
        self.evidence.update(refs)
        return True


def search_graph(
    graph: AuthorizedGraph,
    request: GraphSearchRequest,
    *,
    operation: Operation = "search",
    limits: SearchLimits = SearchLimits(),
    found: Sequence[str] | None = None,
    order: Sequence[str] | None = None,
) -> GraphSearchResult:
    """認可後に順位を付け、経路ごとに閉路を除外する。別の経路の同一根拠は一度だけ返す。

    `found` は公式の関数が返した順のノードの ID。渡すと、その順に関係とともに並べる（D-7164）。
    `order` は全体の表示で選んだノードの ID。件数を増やしても、前に出したものが入れ替わらない。
    """
    browse = operation == "search"
    result = GraphSearchResult(
        partial=graph.partial,
        strategy="graph" if found is not None else "browse" if browse else "traversal",
    )
    # 根拠の行の上限で読んでいない残りがある。読めなかった KB（`partial`）とは分けて知らせる。
    if graph.truncated:
        result._stops.add("evidence")
    index = _Index()
    deadline = monotonic() + limits.seconds
    try:
        index.load(graph, request, deadline)
        keys = found if found is not None else order
        if keys is None:
            seeds = index.seeds(request, operation)
        else:
            seeds = list(dict.fromkeys(key for key in keys if key in index.nodes))
        if found is not None:
            for rank, key in enumerate(seeds, 1):
                index.nodes[key].ranks["graph"] = rank
    except TimeoutError:
        result._stops.add("time")
        result.truncated = True
        return result
    selected = _Selection()
    limit = request.limit
    result._seed_count = len(seeds)
    if browse:
        result._total = len(seeds)
    elif operation == "neighbors" and seeds:
        result._total = index.neighbors(seeds[0], request.max_hops)
    if len(seeds) > limit:
        result._stops.add("seeds")
    queue = deque(GraphPath(nodes=[key], edges=[]) for key in seeds[:limit])
    visits = 0
    while queue:
        expired = monotonic() >= deadline
        if expired or visits >= limits.visits:
            result._stops.add("time" if expired else "visits")
            break
        path = queue.popleft()
        visits += 1
        here = path.nodes[-1]
        if operation != "paths" or here == request.target_id:
            if not selected.add(index, path, limit, limits, result._stops):
                continue
            if path.edges:
                result.paths.append(path)
                if len(result.paths) >= (limits.paths or limit):
                    if queue or (
                        operation != "paths"
                        and len(path.edges) < request.max_hops
                        and any(n not in path.nodes for n, _ in index.adjacent.get(here, ()))
                    ):
                        result._stops.add("paths")
                    break
            if operation == "paths":
                continue
        if len(path.edges) >= request.max_hops or browse:
            continue
        links = index.adjacent.get(here, [])
        if len(links) > limits.fanout:
            result._stops.add("fanout")
        for target, link in links[: limits.fanout]:
            if target in path.nodes:
                continue
            if len(queue) + visits >= limits.visits:
                result._stops.add("visits")
                break
            queue.append(GraphPath(nodes=path.nodes + [target], edges=path.edges + [link]))
    if browse:
        for edge in index.edges.values():
            if monotonic() >= deadline:
                result._stops.add("time")
                break
            if edge.source not in selected.nodes or edge.target not in selected.nodes:
                continue
            if not selected.add(
                index,
                GraphPath(nodes=[edge.source, edge.target], edges=[edge.id]),
                limit,
                limits,
                result._stops,
            ):
                break
    result.truncated = bool(result._stops)
    result.nodes = list(selected.nodes.values())
    result.edges = list(selected.edges.values())
    result.evidence = list(selected.evidence.values())
    return result
