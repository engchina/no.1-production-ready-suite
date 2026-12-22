"""管理者が指定した原文と両端を現在の公開版で再検証する。"""

from hashlib import sha256

from app.clients.graph_authorized import (
    MAX_EVIDENCE_ROWS,
    AuthorizedEdge,
    AuthorizedGraph,
    AuthorizedNode,
    Evidence,
    _Budget,
    _head,
    _read,
)
from app.clients.graph_config_store import _settings
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import _execute, _fetch_one, _int_value, _json_bind, _json_input_sizes
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_search import _id
from app.schemas.graph_governance import CreateEdge, GraphEdit


def _snapshot(jobs: GraphJobs, build: str, *, original: bool = False) -> AuthorizedGraph:
    budget = _Budget(MAX_EVIDENCE_ROWS)
    graph = _read(jobs.conn, jobs.kb_id, {}, budget, original=original)
    if graph.partial or budget.remaining <= 0 or any(n.build_id != build for n in graph.nodes):
        raise BuildConflict
    return graph


def allowed_types(config: GraphBuildConfig, source: str | None, target: str | None) -> list[str]:
    """管理画面と登録時の判定で向きと端点の制約をそろえる。"""
    aliases = {m.source: m.target for m in config.entity_mappings}
    mapped = {m.source for m in config.relation_mappings}

    def matches(actual: str | None, types: tuple[str, ...]) -> bool:
        for key in types:
            while key in aliases:
                key = aliases[key]
            if actual == key:
                return True
        return not types

    return [
        t.id
        for t in config.relation_types
        if t.id not in mapped
        and (
            (matches(source, t.source_types) and matches(target, t.target_types))
            or (
                not t.directed
                and matches(target, t.source_types)
                and matches(source, t.target_types)
            )
        )
    ]


def _check(
    config: GraphBuildConfig,
    a: AuthorizedNode,
    b: AuthorizedNode,
    type_id: str | None,
    label: str | None,
    edges: tuple[AuthorizedEdge, ...],
    *,
    skip: int | None = None,
) -> str:
    if config.entities_only or a.item_id == b.item_id or a.merge_into or b.merge_into:
        raise BuildConflict
    directed = True
    if config.relation_types:
        if label or not type_id or any(m.source == type_id for m in config.relation_mappings):
            raise BuildConflict
        relation = next((t for t in config.relation_types if t.id == type_id), None)
        if not relation:
            raise BuildConflict
        label = relation.name
        directed = relation.directed
        if type_id not in allowed_types(config, a.type_id, b.type_id):
            raise BuildConflict
    elif type_id or not label:
        raise BuildConflict
    pairs = {(a.item_id, b.item_id)}
    if not directed:
        pairs.add((b.item_id, a.item_id))
    if any(
        e.item_id != skip
        and (e.source_id, e.target_id) in pairs
        and ((type_id and e.type_id == type_id) or e.type_name == label)
        for e in edges
    ):
        raise BuildConflict
    return label


def _payload(
    ref: Evidence, type_id: str | None, label: str, *, draft: bool, pending: bool = False
) -> str | None:
    evidence = {
        "evidence": [
            {
                "document_id": ref.document_id,
                "chunk_set_id": ref.chunk_set_id,
                "chunk_id": ref.chunk_id,
                "row_id": ref.row_id,
                "chunk_pk": ref.chunk_pk,
                "text_sha256": sha256(ref.text.encode()).hexdigest(),
                "element_ids": list(ref.element_ids),
            }
        ]
    }
    # 確認待ちでは端点へのアクセスを検査する。関係自体の根拠にはしない。
    if pending and not draft:
        raise BuildConflict
    field = "pending_access" if pending else "review"
    return _json_bind(
        {
            "origin": "manual",
            "type_id": type_id,
            "type_name": label,
            **({field: evidence} if draft else evidence),
        }
    )


def stage_edge(jobs: GraphJobs, request: CreateEdge) -> str:
    jobs._writing()
    if not jobs.active:
        raise KeyError
    head = _head(jobs.conn, jobs.kb_id)
    if not head or head["build_id"] != request.build_id or not request.confirmed:
        raise BuildConflict
    config = _settings(head).config
    graph = _snapshot(jobs, request.build_id)
    nodes = {_id(n, "n", n.item_id): n for n in graph.nodes}
    if request.source not in nodes or request.target not in nodes:
        raise BuildConflict
    a, b = nodes[request.source], nodes[request.target]
    ref = next(
        (
            r
            for r in a.evidence
            if _id(a, "s", r.document_id, r.chunk_set_id, r.chunk_id) == request.source_id
        ),
        None,
    )
    if request.defer_proof and request.source_id is None and a.evidence:
        ref = a.evidence[0]
    if not ref:
        raise BuildConflict
    original = _snapshot(jobs, request.build_id, original=True)
    label = _check(config, a, b, request.type_id, request.label, original.edges + graph.edges)
    args = {"kb": jobs.kb_id, "job": request.build_id}
    # GraphJobs が KB 行をロックしている。抽出元の番号から独立した負の番号を割り当てる。
    row = _fetch_one(
        jobs.conn,
        """SELECT LEAST(NVL(MIN(edge_id),0),0)-1 AS next_id
        FROM rag_kb_graph_edges WHERE knowledge_base_id=:kb AND build_id=:job""",
        args,
    )
    if not row or _int_value(row["next_id"]) >= 0:
        raise BuildConflict
    key = _int_value(row["next_id"])
    _execute(
        jobs.conn,
        """INSERT INTO rag_kb_graph_edges
         (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
         VALUES (:kb,:job,:item,:src,:tgt,:payload)""",
        {
            **args,
            "item": key,
            "src": a.item_id,
            "tgt": b.item_id,
            "payload": _payload(
                ref, request.type_id, label, draft=True, pending=request.defer_proof
            ),
        },
        input_sizes=_json_input_sizes("payload"),
    )
    return _id(a, "e", key)


def attach_proof(
    jobs: GraphJobs, edge: AuthorizedEdge, config: GraphBuildConfig, source_id: str
) -> None:
    graph = _snapshot(jobs, edge.build_id)
    nodes = {n.item_id: n for n in graph.nodes}
    a, b = nodes.get(edge.source_id), nodes.get(edge.target_id)
    if not edge.manual or not edge.requires_proof or not a or not b or not edge.type_name:
        raise BuildConflict
    ref = next(
        (
            r
            for r in a.evidence
            if _id(a, "s", r.document_id, r.chunk_set_id, r.chunk_id) == source_id
        ),
        None,
    )
    if not ref:
        raise BuildConflict
    _check(
        config, a, b, edge.type_id, None if config.relation_types else edge.type_name, graph.edges
    )
    _execute(
        jobs.conn,
        """UPDATE rag_kb_graph_edges SET edge_json=:payload
        WHERE knowledge_base_id=:kb AND build_id=:job AND edge_id=:item
          AND JSON_VALUE(edge_json,'$.origin')='manual'
          AND JSON_EXISTS(edge_json,'$.pending_access')""",
        {
            "kb": jobs.kb_id,
            "job": edge.build_id,
            "item": edge.item_id,
            "payload": _payload(ref, edge.type_id, edge.type_name, draft=True),
        },
        input_sizes=_json_input_sizes("payload"),
    )


def release_edge(
    jobs: GraphJobs,
    edge: AuthorizedEdge,
    config: GraphBuildConfig,
    edit: GraphEdit,
    *,
    initial: bool,
) -> None:
    graph = _snapshot(jobs, edge.build_id)
    nodes = {n.item_id: n for n in graph.nodes}
    a, b = nodes.get(edge.source_id), nodes.get(edge.target_id)
    if (
        not a
        or not b
        or len(edge.evidence) != 1
        or edge.evidence[0] not in a.evidence
        or not edge.type_name
    ):
        raise BuildConflict
    _check(
        config,
        a,
        b,
        edit.type_id or edge.type_id,
        None if config.relation_types else edge.type_name,
        graph.edges,
        skip=edge.item_id,
    )
    if initial:
        _execute(
            jobs.conn,
            """UPDATE rag_kb_graph_edges SET edge_json=:payload
            WHERE knowledge_base_id=:kb AND build_id=:job AND edge_id=:item
              AND JSON_VALUE(edge_json,'$.origin')='manual'
              AND JSON_EXISTS(edge_json,'$.review')""",
            {
                "kb": jobs.kb_id,
                "job": edge.build_id,
                "item": edge.item_id,
                "payload": _payload(edge.evidence[0], edge.type_id, edge.type_name, draft=False),
            },
            input_sizes=_json_input_sizes("payload"),
        )
