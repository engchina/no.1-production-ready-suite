"""同じ構築に属し、既に原文と照合した候補の型を判定する。公開や統合は行わない。"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

from app.rag.graph_build_config import GraphBuildConfig, TypeMapping
from app.rag.graph_source_evidence import GraphSourceScope


@dataclass(frozen=True, slots=True)
class Entity:
    scope: GraphSourceScope
    key: int
    type_name: str | None


@dataclass(frozen=True, slots=True)
class Relation:
    scope: GraphSourceScope
    key: int
    type_name: str | None
    source: int
    target: int


@dataclass(frozen=True, slots=True)
class Decision:
    type_id: str | None
    reason: Literal["unknown_type", "missing_endpoint", "endpoint_type", "entities_only"] | None = (
        None
    )

    @property
    def allowed(self) -> bool:
        return self.reason is None


@dataclass(frozen=True, slots=True)
class TypeReview:
    scope: GraphSourceScope
    entities: dict[int, Decision]
    relations: dict[int, Decision]


def _resolve(ids: Iterable[str], mappings: tuple[TypeMapping, ...]) -> dict[str, str]:
    # GraphBuildConfig で循環と未定義の参照を検査済み。対応先は端点の条件にも適用する。
    links = {m.source: m.target for m in mappings}
    resolved: dict[str, str] = {}
    for item in ids:
        path = []
        while item in links and item not in resolved:
            path.append(item)
            item = links[item]
        end = resolved.setdefault(item, item)
        for step in path:
            resolved[step] = end
    return resolved


def review_types(
    scope: GraphSourceScope,
    config: GraphBuildConfig,
    entities: Iterable[Entity],
    relations: Iterable[Relation],
) -> TypeReview:
    """型の名称は完全一致で引く。実体の同一性は型や表示名で判定しない。"""
    entity_ids = _resolve((t.id for t in config.entity_types), config.entity_mappings)
    relation_ids = _resolve((t.id for t in config.relation_types), config.relation_mappings)
    names = {t.name: entity_ids[t.id] for t in config.entity_types}
    relation_names = {r.name: relation_ids[r.id] for r in config.relation_types}
    constraints = {
        r.id: (
            r.directed,
            {entity_ids[i] for i in r.source_types},
            {entity_ids[i] for i in r.target_types},
        )
        for r in config.relation_types
    }
    strict = config.mode == "strict"
    nodes: dict[int, Decision] = {}
    edges: dict[int, Decision] = {}
    for node in entities:
        if node.scope != scope or node.key in nodes:
            raise ValueError("構築の範囲または実体の識別子を確認してください。")
        type_id = names.get(node.type_name or "")
        nodes[node.key] = Decision(type_id, "unknown_type" if strict and not type_id else None)

    for edge in relations:
        if edge.scope != scope or edge.key in edges:
            raise ValueError("構築の範囲または関係の識別子を確認してください。")
        relation_id = relation_names.get(edge.type_name or "")
        a, b = nodes.get(edge.source), nodes.get(edge.target)
        if not a or not b or not a.allowed or not b.allowed:
            decision = Decision(relation_id, "missing_endpoint")
        elif config.entities_only:
            decision = Decision(None, "entities_only")
        elif strict and not relation_id:
            decision = Decision(None, "unknown_type")
        elif strict and relation_id:
            directed, sources, targets = constraints[relation_id]
            forward = (not sources or a.type_id in sources) and (
                not targets or b.type_id in targets
            )
            reverse = (not sources or b.type_id in sources) and (
                not targets or a.type_id in targets
            )
            decision = Decision(
                relation_id, None if forward or (not directed and reverse) else "endpoint_type"
            )
        else:
            decision = Decision(relation_id)
        edges[edge.key] = decision
    return TypeReview(scope, nodes, edges)
