"""その要求で認可した部分グラフだけを検索する。識別子は権限の代用にしない。"""

import hashlib
import json
import re
import unicodedata
from collections import defaultdict, deque
from collections.abc import Sequence
from dataclasses import dataclass, field
from time import monotonic
from typing import Protocol

from app.schemas.graph_governance import VerifiedIdentifier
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


def _id(item: Item, kind: str, *keys: object) -> str:
    data = json.dumps([item.knowledge_base_id, item.build_id, kind, *keys], separators=(",", ":"))
    return kind + "_" + hashlib.sha256(data.encode()).hexdigest()


def verified_source(node: Item, proof: VerifiedIdentifier) -> bool:
    return proof.confirmed and any(
        proof.source_id == _id(node, "s", ref.document_id, ref.chunk_set_id, ref.chunk_id)
        and ref.text[proof.start : proof.start + len(proof.value)] == proof.value
        for ref in node.evidence
    )


def _duplicate_mentions(
    nodes: dict[str, Node], edges: Sequence[Edge], manual: dict[str, str], deadline: float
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

    protected = set(manual) | set(manual.values())
    pairs: dict[str, str] = {}
    for members in groups.values():
        if len(members) < 2 or any(
            m in protected or not getattr(nodes[m], "normalize_mention", False) for m in members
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


def _normalize(value: str) -> str:
    return unicodedata.normalize("NFKC", value).casefold().strip()


def _terms(text: str) -> set[str]:
    # 英数字は単語単位、空白で区切られない文字列は隣接する二文字で照合する。
    terms: set[str] = set()
    for part in re.findall(r"[a-z0-9]+|[^\x00-\x7f\W]+", text):
        if part.isascii() or len(part) == 1:
            terms.add(part)
        else:
            terms.update(part[i : i + 2] for i in range(len(part) - 1))
    return terms


@dataclass
class VectorRanking:
    nodes: dict[str, int]
    edges: dict[str, int]
    weights: tuple[float, float]
    k: int


class _IdentityLimit(TimeoutError):
    """同一と確認済みの実体を結ぶ組の数が訪問の予算を超えた。"""


@dataclass
class _Index:
    nodes: dict[str, GraphNode] = field(default_factory=dict)
    edges: dict[str, GraphEdge] = field(default_factory=dict)
    evidence: dict[str, GraphEvidence] = field(default_factory=dict)
    aliases: dict[str, tuple[str, ...]] = field(default_factory=dict)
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
        identity_limit: int = 2000,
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

        identities: dict[tuple[str | None, str, str], list[tuple[str, str]]] = defaultdict(list)
        merges: dict[str, str] = {}
        mentions: dict[str, Node] = {}
        for node in graph.nodes:
            if not include(node):
                continue
            key = _id(node, "n", node.item_id)
            if key in self.nodes:
                raise ValueError("実体の識別子が重複しています。")
            mentions[key] = node
            proof = getattr(node, "identifier", None)
            if proof and not graph.partial and verified_source(node, proof):
                identities[
                    getattr(node, "tenant_id_hash", None), proof.namespace, proof.value
                ].append((key, proof.source_id))
            if owner := getattr(node, "merge_into", None):
                merges[key] = owner
            self.aliases[key] = tuple(getattr(node, "aliases", ()))
            if request.alias_document_id and request.kb_ids == [node.knowledge_base_id]:
                self.aliases[key] += tuple(
                    alias
                    for doc, alias in getattr(node, "document_aliases", ())
                    if doc == request.alias_document_id
                )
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
        if not graph.partial and any(
            getattr(n, "normalize_mention", False) for n in mentions.values()
        ):
            merges.update(_duplicate_mentions(mentions, graph.edges, merges, deadline))
        # 認可済みの同じ版に両方が現れた組だけを代表の下にまとめる。原文と関係は保持する。
        for member, owner in merges.items():
            child, parent = self.nodes[member], self.nodes.get(owner)
            if (
                not parent
                or owner in merges
                or (child.kb_id, child.build_id, child.type_id, child.type_name)
                != (parent.kb_id, parent.build_id, parent.type_id, parent.type_name)
            ):
                continue
            self.projected[member] = owner
            self.aliases[owner] += (child.label, *self.aliases.pop(member))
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
                manual=getattr(edge, "manual", False),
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
        # 各 KB の原文を残し、同一性はこの要求でだけ通れる対称な関係にする。
        remaining = identity_limit
        for members in identities.values():
            pairs = sorted((key, ref) for key, ref in members if key in self.nodes)
            if len(pairs) < 2 or len({self.nodes[key].kb_id for key, _ in pairs}) != len(pairs):
                continue
            for i, (left, first) in enumerate(pairs):
                for right, second in pairs[i + 1 :]:
                    remaining -= 1
                    if remaining < 0:
                        raise _IdentityLimit
                    if monotonic() >= deadline:
                        raise TimeoutError
                    a, b = self.nodes[left], self.nodes[right]
                    link = "i_" + hashlib.sha256((left + right).encode()).hexdigest()
                    self.edges[link] = GraphEdge(
                        id=link,
                        kb_id=a.kb_id,
                        kb_name=a.kb_name,
                        build_id=a.build_id,
                        source=left,
                        target=right,
                        type_id=None,
                        type_name=None,
                        evidence_ids=[first, second],
                        same_identity=True,
                        directed=False,
                        peer_kb_id=b.kb_id,
                        peer_build_id=b.build_id,
                    )
                    self.adjacent[left].append((right, link))
                    self.adjacent[right].append((left, link))
        for links in self.adjacent.values():
            links.sort()

    def rerank(
        self, seeds: list[str], ranking: VectorRanking, *, hybrid: bool, direction: str, hops: int
    ) -> list[str]:
        # 関係が近い場合は、指定した向きでその関係をたどれる端点を候補にする。
        keys = set(seeds)
        # 元の実体の順位を認可済みの代表に寄せ、最も高い順位だけを一度使う。
        for original, rank in ranking.nodes.items():
            key = self.projected.get(original, original)
            if key in self.nodes:
                ranks = self.nodes[key].ranks
                ranks["vector"] = min(ranks.get("vector", rank), rank)
                keys.add(key)
        if hops:
            for key, rank in ranking.edges.items():
                edge = self.edges.get(key)
                if not edge:
                    continue
                edge.vector_rank = rank
                for endpoint in (edge.source, edge.target):
                    if edge.directed and (
                        direction == "out"
                        and endpoint != edge.source
                        or direction == "in"
                        and endpoint != edge.target
                    ):
                        continue
                    ranks = self.nodes[endpoint].ranks
                    ranks["relation"] = min(ranks.get("relation", rank), rank)
                    keys.add(endpoint)
            for links in self.adjacent.values():
                links.sort(key=lambda link: ranking.edges.get(link[1], len(ranking.edges) + 1))

        def score(key: str) -> float:
            ranks = self.nodes[key].ranks
            vector_rank = min((ranks[x] for x in ("vector", "relation") if x in ranks), default=0)
            vw, kw = ranking.weights
            score = (vw if hybrid else 1.0) / (ranking.k + vector_rank) if vector_rank else 0.0
            if hybrid and "keyword" in ranks:
                score += kw / (ranking.k + ranks["keyword"])
            return score

        return sorted((key for key in keys if score(key) > 0), key=lambda key: (-score(key), key))

    def seeds(self, req: GraphSearchRequest, operation: Operation, deadline: float) -> list[str]:
        if operation != "search":
            start = req.node_id if operation == "neighbors" else req.source_id
            if operation == "paths" and req.target_id not in self.nodes:
                return []
            return [start] if start and start in self.nodes else []
        if req.mode == "browse":
            return sorted(self.nodes, key=lambda k: (-len(self.adjacent.get(k, ())), k))
        question = _normalize(req.question)
        if not question:
            return []
        # 名称の完全一致、名称を含む質問、部分一致を原文だけの一致より優先する。
        terms = _terms(question)
        ranking = []
        matched: dict[str, int] = {}
        # 複数の原文すべてに出る断片だけでは質問との関連を判断しない。
        common = terms.copy() if req.mode == "question" and len(self.evidence) > 1 else set()
        for evidence in self.evidence.values():
            if not common:
                break
            if monotonic() >= deadline:
                raise TimeoutError
            common.intersection_update(_terms(_normalize(evidence.text)))

        def score(text: str) -> int:
            return len(terms & _terms(text)) + int(question in text)

        def matches(ref: str) -> int:
            if ref not in matched:
                text = _normalize(self.evidence[ref].text)
                matched[ref] = len((terms - common) & _terms(text)) + int(question in text)
            return matched[ref]

        for key, node in self.nodes.items():
            if monotonic() >= deadline:
                raise TimeoutError
            labels = [_normalize(name) for name in (node.label, *self.aliases[key])]
            overlap = max(score(label) for label in labels)
            if question in labels:
                level = 0
            elif any(
                label
                and label in question
                and (not label.isascii() or label in terms or " " in label)
                for label in labels
            ):
                level = 1
            elif overlap:
                level = 2
            elif req.mode == "question" and (
                overlap := max(matches(ref) for ref in node.evidence_ids)
            ):
                level = 3
            else:
                continue
            if level < 2:
                node.ranks["entity"] = 1
            ranking.append((level, -overlap, key))
        keys = [key for _, _, key in sorted(ranking)]
        for rank, key in enumerate(keys, 1):
            ranks = self.nodes[key].ranks
            ranks["keyword"] = rank
            if "entity" in ranks:
                ranks["entity"] = rank
        return keys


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
    ranking: VectorRanking | None = None,
    named_roots_only: bool = False,
) -> GraphSearchResult:
    """認可後に順位を付け、経路ごとに閉路を除外する。別の経路の同一根拠は一度だけ返す。"""
    browse = operation == "search" and request.mode == "browse"
    result = GraphSearchResult(
        partial=graph.partial,
        strategy="browse" if browse else "keyword" if operation == "search" else "traversal",
    )
    index = _Index()
    deadline = monotonic() + limits.seconds
    try:
        index.load(graph, request, deadline, limits.visits)
        if (
            ranking is not None
            and operation == "search"
            and not browse
            and request.strategy in ("hybrid", "vector")
        ):
            hybrid = request.strategy == "hybrid"
            keyword = index.seeds(request, operation, deadline) if hybrid else []
            seeds = index.rerank(
                keyword, ranking, hybrid=hybrid, direction=request.direction, hops=request.max_hops
            )
            result.strategy = request.strategy
        else:
            seeds = index.seeds(request, operation, deadline)
    except TimeoutError as exc:
        # どちらの上限でも、不完全な索引には続きのページを発行しない。
        result._timed_out = True
        result._stops.add("visits" if isinstance(exc, _IdentityLimit) else "time")
        result.truncated = True
        return result
    if named_roots_only:
        # 計画の起点は名称か別名で一致した全候補から決める。部分一致で表示枠を使わない。
        seeds = [key for key in seeds if "entity" in index.nodes[key].ranks]
        # 認可、同一実体の集約、根拠の照合が済んだ探索用の隣接表で判断する。
        if request.direction == "both":
            for root in seeds[: request.limit]:
                incoming = outgoing = False
                for other, key in index.adjacent.get(root, ()):
                    if other == root:
                        continue
                    edge = index.edges[key]
                    incoming |= not edge.directed or edge.target == root
                    outgoing |= not edge.directed or edge.source == root
                    if incoming and outgoing:
                        break
                if incoming != outgoing:
                    result._only_direction[root] = "in" if incoming else "out"
    selected = _Selection()
    limit = request.limit
    result._seed_count = len(seeds)
    if len(seeds) > limit:
        result._stops.add("seeds")
    queue = deque(GraphPath(nodes=[key], edges=[]) for key in seeds[:limit])
    # 候補で全枠を使い切る前に、上位の起点から到達する経路にも枠を残す。
    deferred: deque[GraphPath] = deque()
    if operation == "search" and not browse and request.max_hops:
        direct = sum("entity" in index.nodes[key].ranks for key in seeds[:limit])
        while len(queue) > max(1, direct, limit // (1 + request.max_hops)):
            deferred.appendleft(queue.pop())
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
