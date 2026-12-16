"""関係の確認は、同じ公開版の両端と根拠に限って有効にする。"""

import json
from hashlib import sha256
from typing import TYPE_CHECKING

from app.clients.graph_job_store import BuildConflict
from app.rag.graph_search import _id
from app.schemas.graph_governance import GraphEdit
from app.schemas.graph_search import AssessmentDetail, DescriptionRange

if TYPE_CHECKING:
    from app.clients.graph_authorized import AuthorizedEdge, AuthorizedGraph, AuthorizedNode


def _context(edge: "AuthorizedEdge", nodes: dict[int, "AuthorizedNode"]) -> str | None:
    def refs(item: "AuthorizedEdge | AuthorizedNode") -> list[tuple[str, str]]:
        return [
            (
                _id(item, "s", r.document_id, r.chunk_set_id, r.chunk_id),
                sha256(r.text.encode()).hexdigest(),
            )
            for r in item.evidence
        ]

    if not edge.evidence:
        return None
    endpoints = []
    for i in (edge.source_id, edge.target_id):
        node = nodes.get(i)
        if (
            not node
            or (edge.knowledge_base_id, edge.build_id) != (node.knowledge_base_id, node.build_id)
            or not node.evidence
            or node.merge_into
        ):
            return None
        endpoints.append((i, node.revision, node.title, node.type_id, refs(node)))
    payload = [
        _id(edge, "e", edge.item_id),
        endpoints,
        refs(edge),
    ]
    return sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def context(edge: "AuthorizedEdge", graph: "AuthorizedGraph") -> str | None:
    if graph.partial:
        return None
    return _context(edge, {n.item_id: n for n in graph.nodes})


def _stamp(
    edge: "AuthorizedEdge", nodes: dict[int, "AuthorizedNode"], edit: GraphEdit
) -> str | None:
    fingerprint = _context(edge, nodes)
    if not fingerprint or not edit.assessment or edit.hidden:
        return None
    payload = [
        fingerprint,
        edit.type_id or edge.type_id,
        edit.description,
        edit.assessment.model_dump(),
    ]
    return sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def checked(
    edge: "AuthorizedEdge", nodes: dict[int, "AuthorizedNode"], edit: GraphEdit
) -> AssessmentDetail | None:
    assessment = edit.assessment
    if (
        not assessment
        or not edit.assessment_stamp
        or edit.assessment_stamp != _stamp(edge, nodes, edit)
    ):
        return None
    quote = assessment.condition
    span = None
    if quote:
        ref = next(
            (
                r
                for r in edge.evidence
                if _id(edge, "s", r.document_id, r.chunk_set_id, r.chunk_id) == quote.source_id
            ),
            None,
        )
        if not ref or not quote.value.strip() or not ref.text.startswith(quote.value, quote.start):
            return None
        span = DescriptionRange(
            source_id=quote.source_id, start=quote.start, end=quote.start + len(quote.value)
        )
    return AssessmentDetail(status=assessment.status, condition=span)


def prepare(
    edge: "AuthorizedEdge", graph: "AuthorizedGraph", edit: GraphEdit, *, save: bool
) -> GraphEdit:
    nodes = {node.item_id: node for node in graph.nodes}
    if save:
        edit = edit.model_copy(update={"assessment_stamp": _stamp(edge, nodes, edit)})
    if graph.partial or not checked(edge, nodes, edit):
        raise BuildConflict
    return edit


def sanitized(edge: "AuthorizedEdge", graph: "AuthorizedGraph", edits: list[GraphEdit]) -> None:
    nodes = {node.item_id: node for node in graph.nodes}
    for edit in edits:
        if graph.partial or not checked(edge, nodes, edit):
            edit.assessment = None
