"""DB の意味層を閲覧用のグラフに投影する（#6349）。"""

from __future__ import annotations

from typing import Any

from .object_identity import catalog_match_key
from .ontology_models import (
    JoinCondition,
    OntologyEdge,
    OntologyEdgeKind,
    OntologyNode,
    OntologyNodeKind,
    OntologyProvenance,
    OntologyReviewStatus,
    OntologySourceKind,
    PhysicalColumnRef,
    PhysicalMapping,
)
from .ontology_semantic_layer import SemanticLayer
from .ontology_store import stable_ontology_id


def semantic_graph(source: Any, layer: SemanticLayer, revision: str) -> Any:
    tables = {c.table for c in layer.concepts}
    allowed_cols = {f"{c.table}.{a.column}" for c in layer.concepts for a in c.attributes}
    objects = {}
    columns = {}
    nodes = []
    for node in source.nodes:
        metadata = node.metadata
        key = catalog_match_key(
            str(metadata.get("owner", "")), str(metadata.get("object_name", ""))
        )
        if node.kind in {OntologyNodeKind.TABLE, OntologyNodeKind.VIEW} and key in tables:
            objects[key] = node
        elif node.kind == OntologyNodeKind.COLUMN and key in tables:
            column_key = f"{key}.{catalog_match_key(str(metadata.get('column_name', '')))}"
            if column_key not in allowed_cols:
                continue
            columns[column_key] = node
        else:
            continue
        nodes.append(node.model_copy(update={"revision_id": revision}))
    ids = {node.id for node in nodes}
    edges = [
        e.model_copy(update={"revision_id": revision})
        for e in source.edges
        if e.source_node_id in ids
        and e.target_node_id in ids
        and e.kind == OntologyEdgeKind.CONTAINS
    ]
    provenance = OntologyProvenance(
        source_kind=OntologySourceKind.INFERRED, source_detail="DB の意味層"
    )

    def edge(kind: OntologyEdgeKind, a: str, b: str, label: str, **data: Any) -> None:
        edges.append(
            OntologyEdge(
                id=stable_ontology_id(
                    "semantic_edge", kind.value, a, b, data.get("join_conditions", [])
                ),
                revision_id=revision,
                source_node_id=a,
                target_node_id=b,
                kind=kind,
                relationship_name_ja=label,
                provenance=provenance,
                review_status=OntologyReviewStatus.APPROVED,
                **data,
            )
        )

    concept_ids = {}
    refs = {}
    for concept in layer.concepts:
        obj = objects[concept.table]
        mapping = obj.physical_mappings[0]
        cid = stable_ontology_id("semantic_concept", concept.table)
        concept_ids[concept.table] = cid
        nodes.append(
            OntologyNode(
                id=cid,
                revision_id=revision,
                kind=OntologyNodeKind.BUSINESS_ENTITY,
                technical_name=concept.table,
                business_name_ja=concept.name,
                description_ja=concept.description,
                aliases=concept.synonyms,
                physical_mappings=[mapping],
                provenance=provenance,
                review_status=OntologyReviewStatus.APPROVED,
                metadata={"synonyms": concept.synonyms, "qa_synonyms": concept.qa_synonyms},
            )
        )
        edge(OntologyEdgeKind.MAPS_TO, cid, obj.id, "表に対応")
        for attr in concept.attributes:
            key = f"{concept.table}.{attr.column}"
            col = columns[key]
            ref = PhysicalColumnRef(
                node_id=col.id,
                owner=mapping.object_ref.owner,
                object_name=mapping.object_ref.object_name,
                column_name=col.metadata["column_name"],
            )
            refs[key] = (cid, ref)
            aid = stable_ontology_id("semantic_attribute", key)
            nodes.append(
                OntologyNode(
                    id=aid,
                    revision_id=revision,
                    kind=OntologyNodeKind.PROPERTY,
                    technical_name=attr.column,
                    business_name_ja=attr.name,
                    description_ja=attr.description,
                    aliases=attr.synonyms,
                    provenance=provenance,
                    review_status=OntologyReviewStatus.APPROVED,
                    physical_mappings=[
                        PhysicalMapping(object_ref=mapping.object_ref, column_refs=[ref])
                    ],
                    metadata={
                        "examples": attr.examples,
                        "format": attr.format,
                        "synonyms": attr.synonyms,
                        "qa_synonyms": attr.qa_synonyms,
                    },
                )
            )
            edge(OntologyEdgeKind.CONTAINS, cid, aid, "属性")
            edge(OntologyEdgeKind.MAPS_TO, aid, col.id, "列に対応")
    for j in layer.joins:
        conditions = [
            JoinCondition(left=refs[s][1], right=refs[t][1], ordinal=i)
            for i, (s, t) in enumerate(zip(j.source, j.target, strict=True), 1)
        ]
        edge(
            OntologyEdgeKind.JOINS,
            refs[j.source[0]][0],
            refs[j.target[0]][0],
            "結合",
            join_conditions=conditions,
            metadata={
                "evidence": j.evidence,
                "source_columns": j.source,
                "target_columns": j.target,
                "is_default": j.is_default,
                "verified": j.verified,
            },
        )
    return source.model_copy(
        update={
            "revision": source.revision.model_copy(update={"id": revision}),
            "nodes": nodes,
            "edges": edges,
        }
    )
