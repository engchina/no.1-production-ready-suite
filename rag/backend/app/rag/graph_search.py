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


@dataclass(frozen=True)
class SearchLimits:
    fanout: int = 50
    visits: int = 2000
    seconds: float = 2.0
    evidence: int = 200


def item_key(knowledge_base_id: str, build_id: str, kind: str, *keys: object) -> str:
    data = json.dumps([knowledge_base_id, build_id, kind, *keys], separators=(",", ":"))
    return kind + "_" + hashlib.sha256(data.encode()).hexdigest()


def _id(item: Item, kind: str, *keys: object) -> str:
    return item_key(item.knowledge_base_id, item.build_id, kind, *keys)


def _duplicate_mentions(
    nodes: dict[str, Node], edges: Sequence[Edge], deadline: float
) -> dict[str, str]:
    """全出典の同じ一箇所に由来する重複だけを、認可済みの範囲内でまとめる。"""
    groups: dict[tuple[object, ...], list[str]] = defaultdict(list)
    for key, node in nodes.items():
        if monotonic() >= deadline:
            raise TimeoutError
        if not node.title.strip() or not (node.type_id or (node.type_name or "").strip()):
            continue
        refs = tuple(
            sorted(
                (
                    r.document_id,
                    r.chunk_set_id,
                    r.chunk_id,
                    r.element_ids,
                    getattr(r, "row_id", 0),
                    getattr(r, "chunk_pk", 0),
                )
                for r in node.evidence
            )
        )
        groups[
            (
                getattr(node, "tenant_id_hash", None),
                node.knowledge_base_id,
                node.build_id,
                node.type_id,
                node.type_name,
                node.title,
                refs,
            )
        ].append(key)

    pairs: dict[str, str] = {}
    for members in groups.values():
        if len(members) < 2 or any(
            not getattr(nodes[m], "normalize_mention", False) for m in members
        ):
            continue
        first = nodes[members[0]]
        # 重なりのある出現も複数と数える。表記の類似や別の箇所だけでは判定できない。
        for ref in first.evidence:
            if monotonic() >= deadline:
                raise TimeoutError
            start = ref.text.find(first.title)
            if start < 0 or ref.text.find(first.title, start + 1) >= 0:
                break
        else:
            owner = min(members, key=lambda k: nodes[k].item_id)
            pairs.update((key, owner) for key in members)
    if not pairs:
        return {}
    # 実体同士の関係を自己参照にしてしまう候補群は丸ごと残す。
    separate: set[str] = set()
    for edge in edges:
        if monotonic() >= deadline:
            raise TimeoutError
        if edge.evidence and edge.source_id != edge.target_id:
            source_owner = pairs.get(_id(edge, "n", edge.source_id))
            if source_owner and source_owner == pairs.get(_id(edge, "n", edge.target_id)):
                separate.add(source_owner)
    return {k: v for k, v in pairs.items() if k != v and v not in separate}


@dataclass
class _Index:
    nodes: dict[str, GraphNode] = field(default_factory=dict)
    edges: dict[str, GraphEdge] = field(default_factory=dict)
    evidence: dict[str, GraphEvidence] = field(default_factory=dict)
    projected: dict[str, str] = field(default_factory=dict)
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

        mentions: dict[str, Node] = {}
        for node in graph.nodes:
            if not include(node):
                continue
            key = _id(node, "n", node.item_id)
            if key in self.nodes:
                raise ValueError("実体の識別子が重複しています。")
            mentions[key] = node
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
        # 読み切れなかったときも同じ規則でまとめる。番号の小さい順に読むので代表は変わらず、
        # 全体の表示で得た ID を、少数だけ読む展開・経路・出力にそのまま使える（#7171）。
        merges = (
            _duplicate_mentions(mentions, graph.edges, deadline)
            if any(getattr(n, "normalize_mention", False) for n in mentions.values())
            else {}
        )
        # 認可済みの同じ版に両方が現れた組だけを代表の下にまとめる。原文と関係は保持する。
        for member, owner in merges.items():
            child, parent = self.nodes[member], self.nodes[owner]
            self.projected[member] = owner
            parent.evidence_ids = list(dict.fromkeys(parent.evidence_ids + child.evidence_ids))
            del self.nodes[member]
        for edge in graph.edges:
            if not include(edge):
                continue
            source, target = _id(edge, "n", edge.source_id), _id(edge, "n", edge.target_id)
            source, target = self.projected.get(source, source), self.projected.get(target, target)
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
                directed=getattr(edge, "directed", True),
                type_id=edge.type_id,
                type_name=edge.type_name,
                evidence_ids=self._refs(edge),
            )
            # 無向の関係では格納時の始点と終点に意味がない。自己ループは一度だけ数える。
            direction = request.direction if self.edges[key].directed else "both"
            if direction != "in":
                self.adjacent[source].append((target, key))
            if direction != "out" and (source != target or direction == "in"):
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
        if len(self.nodes.keys() | nodes.keys()) > limit:
            exceeded.add("nodes")
        if len(self.edges.keys() | edges.keys()) > limit:
            exceeded.add("edges")
        if len(self.evidence.keys() | refs.keys()) > limits.evidence:
            exceeded.add("evidence")
        if exceeded:
            stops.update(exceeded)
            return False
        self.nodes.update(nodes)
        self.edges.update(edges)
        self.evidence.update(refs)
        return True


def _step_sources(index: _Index, path: GraphPath) -> set[tuple[str, str, str]]:
    # 近傍探索では直前までの経路は採用済み。同じ原文の別 KB での公開は
    # 順位の計算でのみ一つに数え、表示する根拠の所属はそのままにする。
    refs = set(index.nodes[path.nodes[-1]].evidence_ids)
    if path.edges:
        refs.update(index.edges[path.edges[-1]].evidence_ids)
    return {
        (ref.document_id, ref.chunk_set_id, ref.chunk_id)
        for ref in (index.evidence[key] for key in refs)
    }


def search_graph(
    graph: AuthorizedGraph,
    request: GraphSearchRequest,
    *,
    operation: Operation = "search",
    limits: SearchLimits = SearchLimits(),
    found: Sequence[str] | None = None,
) -> GraphSearchResult:
    """認可後に順位を付け、経路ごとに閉路を除外する。別の経路の同一根拠は一度だけ返す。

    `found` は公式の関数が返した順のノードの ID。渡すと、その順に関係とともに並べる（D-7164）。
    """
    browse = operation == "search"
    result = GraphSearchResult(
        partial=graph.partial,
        strategy="graph" if found is not None else "browse" if browse else "traversal",
    )
    index = _Index()
    deadline = monotonic() + limits.seconds
    try:
        index.load(graph, request, deadline)
        if found is None:
            seeds = index.seeds(request, operation)
        else:
            owners = (index.projected.get(key, key) for key in found)
            seeds = list(dict.fromkeys(key for key in owners if key in index.nodes))
            for rank, key in enumerate(seeds, 1):
                index.nodes[key].ranks["graph"] = rank
    except TimeoutError:
        # 不完全な索引には続きのページを発行しない。
        result._timed_out = True
        result._stops.add("time")
        result.truncated = True
        return result
    selected = _Selection()
    limit = request.limit
    result._seed_count = len(seeds)
    if len(seeds) > limit:
        result._stops.add("seeds")
    queue = deque(GraphPath(nodes=[key], edges=[]) for key in seeds[:limit])
    deferred: deque[GraphPath] = deque()
    prefer = operation == "neighbors" and request.prefer_new_evidence
    seen_sources: set[tuple[str, str, str]] = set()
    visits = 0
    while queue or deferred:
        expired = monotonic() >= deadline
        if expired or visits >= limits.visits:
            result._timed_out = expired
            result._stops.add("time" if expired else "visits")
            break
        pending = bool(queue)
        path = queue.popleft() if pending else deferred.popleft()
        if prefer:
            sources = _step_sources(index, path)
            # 既出の原文だけの候補は一度だけ保留する。新しい原文に進めない
            # ときは先に保留した順に戻り、その先の関係も通常どおり探索する。
            if pending and path.edges and sources <= seen_sources:
                deferred.append(path)
                continue
        visits += 1
        here = path.nodes[-1]
        if operation != "paths" or here == request.target_id:
            if not selected.add(index, path, limit, limits, result._stops):
                continue
            if prefer:
                seen_sources.update(sources)
            if path.edges:
                result.paths.append(path)
                if len(result.paths) >= limit:
                    if bool(queue or deferred) or (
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
            if len(queue) + visits + (len(deferred) if prefer else 0) >= limits.visits:
                result._stops.add("visits")
                break
            queue.append(GraphPath(nodes=path.nodes + [target], edges=path.edges + [link]))
    if browse:
        for edge in index.edges.values():
            if monotonic() >= deadline:
                result._timed_out = True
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


def find_source(graph: AuthorizedGraph, source_id: str) -> GraphEvidence:
    """認可済み部分グラフに今も含まれる版の原文だけを返す。"""
    for items in (graph.nodes, graph.edges):
        for item in items:
            for ref in item.evidence:
                if _id(item, "s", ref.document_id, ref.chunk_set_id, ref.chunk_id) == source_id:
                    index = _Index()
                    index._refs(item)
                    return index.evidence[source_id]
    raise KeyError
