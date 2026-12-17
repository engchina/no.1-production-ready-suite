"""手動・自動の共通公開処理。呼び出し元が一つのトランザクションで確定する。"""

import json
import re
from collections import Counter, defaultdict
from typing import Protocol

from app.clients.graph_candidate import CandidateError, _verify
from app.clients.graph_candidate_cleanup import CandidateUnconfirmed, _graph_exists, _source
from app.clients.graph_draft_review import DraftReview, draft_token
from app.clients.graph_hidden import HiddenReview, carry_hidden
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.graph_relation_map import approved_proposals
from app.clients.graph_replay import carry_edits
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _execute_count,
    _executemany,
    _fetch_all,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
)
from app.rag.graph_build_config import GraphBuildConfig
from app.rag.graph_source_evidence import GraphSourceRow, GraphSourceScope
from app.rag.graph_type_policy import Entity, Relation, TypeReview, review_types
from app.schemas.document import DocumentChunkView
from app.schemas.graph_governance import MAPPING_ACTOR, GraphEdit
from app.schemas.graph_jobs import GraphBuild, GraphEstimate


class Inputs(Protocol):
    @property
    def tenant_id_hash(self) -> str | None: ...
    @property
    def versions(self) -> dict[tuple[str, str], int]: ...
    @property
    def chunks(self) -> list[DocumentChunkView]: ...
    @property
    def config(self) -> GraphBuildConfig: ...


class Loader(Protocol):
    def __call__(
        self, connection: OracleConnectionProtocol, /, *, knowledge_base_id: str, build_id: str
    ) -> Inputs: ...


def _sources(
    conn: OracleConnectionProtocol, scope: GraphSourceScope, inputs: Inputs
) -> list[GraphSourceRow]:
    current = {
        (c.document_id, c.metadata.get("chunk_set_id"), c.chunk_id): c for c in inputs.chunks
    }
    if (
        not current
        or len(current) != len(inputs.chunks)
        or Counter((doc, version) for doc, version, _ in current) != inputs.versions
    ):
        raise BuildConflict
    rows: list[GraphSourceRow] = []
    chunks = []
    for stored in _fetch_all(
        conn,
        f"""SELECT id,document_id,chunk_set_id,chunk_id,element_ids,text_sha256
        FROM {scope.source} ORDER BY id""",
        {},
    ):
        version = str(stored["chunk_set_id"])
        chunk = current.pop((str(stored["document_id"]), version, str(stored["chunk_id"])), None)
        if not chunk or stored["id"] != len(rows) + 1:
            raise BuildConflict
        row = GraphSourceRow.capture(scope, len(rows) + 1, version, chunk)
        if row.text_sha256 != stored["text_sha256"] or list(row.element_ids) != json.loads(
            str(stored["element_ids"])
        ):
            raise BuildConflict
        rows.append(row)
        chunks.append(chunk)
    if current:
        raise BuildConflict
    cursor = conn.cursor()
    try:
        _verify(cursor, scope.source.removesuffix("_S"), scope, rows, chunks)
    finally:
        cursor.close()
    return rows


def _evidence(
    conn: OracleConnectionProtocol, name: str, rows: list[GraphSourceRow]
) -> dict[tuple[str, int], list[dict[str, object]]]:
    refs: dict[tuple[str, int], list[dict[str, object]]] = defaultdict(list)
    links = _fetch_all(
        conn,
        f"""SELECT m.kind,m.item_id,m.chunk_pk,
        JSON_VALUE(JSON(c.doc_key),'$.KEY.ID' RETURNING NUMBER) AS row_no
        FROM (SELECT 'N' AS kind,entity_id AS item_id,chunk_pk FROM "AI$GRAPH$CE_{name}"
        UNION ALL SELECT 'E',relationship_id,chunk_pk FROM "AI$GRAPH$CR_{name}") m
        LEFT JOIN "AI$GRAPH$CH_{name}" c ON c.chunk_pk=m.chunk_pk ORDER BY m.chunk_pk""",
        {},
    )
    for link in links:
        index = _int_value(link["row_no"])
        if not 1 <= index <= len(rows):
            raise BuildConflict
        row = rows[index - 1]
        refs[str(link["kind"]), _int_value(link["item_id"])].append(
            {
                "chunk_pk": link["chunk_pk"],
                "row_id": index,
                "document_id": row.document_id,
                "chunk_set_id": row.chunk_set_id,
                "chunk_id": row.chunk_id,
                "element_ids": row.element_ids,
                "text_sha256": row.text_sha256,
            }
        )
    return refs


def _type(value: object) -> str | None:
    return str(value) if value is not None else None


def _extracted(
    conn: OracleConnectionProtocol, scope: GraphSourceScope, inputs: Inputs
) -> tuple[
    list[dict[str, object]],
    list[Entity],
    list[Relation],
    dict[tuple[str, int], list[dict[str, object]]],
    TypeReview,
]:
    name = scope.source.removesuffix("_S")
    rows = _sources(conn, scope, inputs)
    refs = _evidence(conn, name, rows)
    raw = _fetch_all(
        conn, f'SELECT entity_id,entity_type,entity_title FROM "AI$GRAPH$ENT_{name}"', {}
    )
    entities = [Entity(scope, _int_value(r["entity_id"]), _type(r["entity_type"])) for r in raw]
    relations = [
        Relation(
            scope,
            _int_value(r["relationship_id"]),
            _type(r["relationship_type"]),
            _int_value(r["source_entity_id"]),
            _int_value(r["target_entity_id"]),
        )
        for r in _fetch_all(
            conn,
            f"""SELECT relationship_id,relationship_type,source_entity_id,target_entity_id
        FROM "AI$GRAPH$REL_{name}" """,
            {},
        )
    ]
    review = review_types(scope, inputs.config, entities, relations)
    return raw, entities, relations, refs, review


def _materialize(
    conn: OracleConnectionProtocol, scope: GraphSourceScope, inputs: Inputs
) -> dict[int, str]:
    raw, entities, relations, refs, review = _extracted(conn, scope, inputs)
    proposals = {}
    if (
        inputs.config.map_relations
        and inputs.config.relation_types
        and any(
            not d.type_id and d.reason in (None, "unknown_type") for d in review.relations.values()
        )
    ):
        proposals = approved_proposals(conn, scope, inputs, raw, entities, relations, refs, review)
    drafts: dict[int, str] = {}
    binds = {"kb": scope.knowledge_base_id, "job": scope.build_id}
    nodes = []
    edges = []
    for entity, item in zip(entities, raw, strict=True):
        decision = review.entities[entity.key]
        if not decision.allowed:
            continue
        if not refs["N", entity.key] or not str(item["entity_title"] or "").strip():
            raise BuildConflict
        nodes.append(
            {
                **binds,
                "item": entity.key,
                "payload": _json_bind(
                    {
                        "title": item["entity_title"],
                        "type_id": decision.type_id,
                        "type_name": entity.type_name,
                        "evidence": refs["N", entity.key],
                    }
                ),
            }
        )
    if not nodes:
        raise BuildConflict
    for relation in relations:
        decision = review.relations[relation.key]
        proposal = proposals.get(relation.key) if not decision.type_id else None
        pending = bool(proposal and decision.reason == "unknown_type")
        if not decision.allowed and not pending:
            continue
        if proposal:
            drafts[relation.key] = proposal
        if not refs["E", relation.key]:
            raise BuildConflict
        edges.append(
            {
                **binds,
                "item": relation.key,
                "src": relation.source,
                "tgt": relation.target,
                "payload": _json_bind(
                    {
                        "type_id": decision.type_id,
                        "type_name": relation.type_name,
                        **({"origin": "mapping"} if proposal else {}),
                        **(
                            {"suggestion": {"evidence": refs["E", relation.key]}}
                            if pending
                            else {"evidence": refs["E", relation.key]}
                        ),
                    }
                ),
            }
        )
    _executemany(
        conn,
        """INSERT INTO rag_kb_graph_nodes (knowledge_base_id,build_id,node_id,node_json)
        VALUES (:kb,:job,:item,:payload)""",
        nodes,
        input_sizes=_json_input_sizes("payload"),
    )
    if edges:
        _executemany(
            conn,
            """INSERT INTO rag_kb_graph_edges
            (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
            VALUES (:kb,:job,:item,:src,:tgt,:payload)""",
            edges,
            input_sizes=_json_input_sizes("payload"),
        )

    return drafts


def _stage_drafts(jobs: GraphJobs, build: str, drafts: dict[int, str]) -> None:
    # 非表示・公開済みの訂正が優先する。自動公開の KB でも提案は審査待ちで保存する。
    if not drafts:
        return
    _executemany(
        jobs.conn,
        """INSERT INTO rag_kb_graph_edits
       (knowledge_base_id,build_id,item_kind,item_id,revision,state,actor_uuid,edit_json)
       SELECT :kb,:job,'e',:item,1,'REVIEW',:actor,:payload FROM dual
       WHERE NOT EXISTS (SELECT 1 FROM rag_kb_graph_edits
          WHERE knowledge_base_id=:kb AND build_id=:job AND item_kind='e' AND item_id=:item)""",
        [
            {
                "kb": jobs.kb_id,
                "job": build,
                "item": key,
                "actor": MAPPING_ACTOR,
                "payload": _json_bind(GraphEdit(type_id=value).model_dump(mode="json")),
            }
            for key, value in drafts.items()
        ],
        input_sizes=_json_input_sizes("payload"),
    )


def review_scope(
    jobs: GraphJobs, build_id: str, inputs: Inputs, *, lock: bool
) -> tuple[GraphSourceScope, dict[str, object]]:
    """抽出元の所有者を照合し、公開するときだけ状態をロックする。"""
    conn = jobs.conn
    binds = {"kb": jobs.kb_id, "job": build_id}
    candidate = _fetch_one(
        conn,
        """SELECT b.graph_name,b.expected_generation,b.manifest_digest,
        c.config_digest,k.tenant_id_hash,USER AS owner_name FROM rag_kb_graph_builds b
        JOIN rag_kb_graph_configs c ON c.knowledge_base_id=b.knowledge_base_id
            AND c.revision=b.config_revision
        JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
        WHERE b.knowledge_base_id=:kb AND b.build_id=:job AND b.state='REVIEW'
        """
        + ("FOR UPDATE OF b.state" if lock else ""),
        binds,
    )
    if (
        not candidate
        or candidate["tenant_id_hash"] != inputs.tenant_id_hash
        or candidate["config_digest"] != inputs.config.digest
    ):
        raise BuildConflict
    name = str(candidate["graph_name"])
    if not re.fullmatch(r"RAG_G_[0-9A-F]{20}", name):
        raise BuildConflict
    marker = _source(conn, name)
    if (
        not marker
        or not _fetch_one(
            conn,
            """SELECT 1 AS confirmed FROM rag_kb_graph_build_events
        WHERE knowledge_base_id=:kb AND build_id=:job
            AND step_code IN ('CANDIDATE_RESERVED',:marker)
        HAVING COUNT(DISTINCT step_code)=2""",
            {**binds, "marker": marker},
        )
        or not _graph_exists(conn, name)
    ):
        raise BuildConflict
    scope = GraphSourceScope(
        inputs.tenant_id_hash, jobs.kb_id, build_id, str(candidate["owner_name"]), name + "_S", 1
    )
    return scope, candidate


def verify_review(
    jobs: GraphJobs, build: GraphBuild, candidate: dict[str, object]
) -> GraphEstimate:
    current = jobs.preview()
    if (
        not current.document_count
        or current.blocked_document_ids
        or current.generation != candidate["expected_generation"]
        or current.config_revision != build.config_revision
        or current.manifest_digest != candidate["manifest_digest"]
    ):
        raise BuildConflict
    return current


def _publish(
    jobs: GraphJobs,
    build_id: str,
    load_inputs: Loader,
    restore: str | None,
    acknowledge: str | None,
) -> GraphBuild:
    conn = jobs.conn
    binds = {"kb": jobs.kb_id, "job": build_id}
    build = jobs.get(build_id)
    if build.state == "PUBLISHED" and _fetch_one(
        conn,
        "SELECT generation FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb AND build_id=:job",
        binds,
    ):
        return build
    if not jobs.active or build.state != "REVIEW":
        raise BuildConflict
    inputs = load_inputs(conn, knowledge_base_id=jobs.kb_id, build_id=build_id)
    scope, candidate = review_scope(jobs, build_id, inputs, lock=True)
    drafts = _materialize(conn, scope, inputs)
    # 物化中に所属・解析結果・設定・公開先が変わった場合にも旧版を維持する。
    current = verify_review(jobs, build, candidate)
    if (
        _execute_count(
            conn,
            """UPDATE rag_kb_graph_builds SET state='PUBLISHED',finished_at=SYSTIMESTAMP
            WHERE knowledge_base_id=:kb AND build_id=:job AND state='REVIEW'""",
            binds,
        )
        != 1
    ):
        raise BuildConflict
    if current.generation:
        if (
            _execute_count(
                conn,
                """UPDATE rag_kb_graph_heads SET build_id=:job,generation=generation+1,
            published_at=SYSTIMESTAMP,publisher_uuid=:actor
            WHERE knowledge_base_id=:kb AND generation=:expected""",
                {**binds, "actor": jobs.actor, "expected": current.generation},
            )
            != 1
        ):
            raise BuildConflict
    else:
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_heads (knowledge_base_id,build_id,generation,publisher_uuid)
            VALUES (:kb,:job,1,:actor)""",
            {**binds, "actor": jobs.actor},
        )
    if current.generation:
        pending = draft_token(jobs, build_id, current.generation)
        if acknowledge is not None and acknowledge != pending:
            raise BuildConflict
        try:
            carry_hidden(jobs, build_id, current.generation, restore)
        except HiddenReview as warning:
            if pending:
                raise DraftReview(pending, warning) from warning
            raise
        if pending:
            if not acknowledge:
                raise DraftReview(pending)
            jobs._event(build_id, "DRAFT_REVIEW_CONFIRMED")
        carry_edits(jobs, build_id, current.generation, inputs.config)
        # 前版との照合中にも所属・原文への権限や構築条件は変わり得る。
        latest = jobs.preview()
        if (
            latest.generation != current.generation + 1
            or latest.config_revision != current.config_revision
            or latest.manifest_digest != current.manifest_digest
            or latest.blocked_document_ids
        ):
            raise BuildConflict
    elif restore or acknowledge:
        raise BuildConflict
    _stage_drafts(jobs, build_id, drafts)
    jobs._event(build_id, "PUBLISHED")
    return jobs.get(build_id)


def publish(
    connection: OracleConnectionProtocol,
    *,
    knowledge_base_id: str,
    build_id: str,
    load_inputs: Loader,
    restore_unmatched: str | None = None,
    acknowledge_drafts: str | None = None,
) -> GraphBuild:
    """現在の利用者が読める KB 全体を検査し、公開失敗時は部分的な書き込みも残さない。"""
    jobs = GraphJobs(connection, knowledge_base_id, write=True)
    _execute(connection, "SAVEPOINT graph_publish", {})
    try:
        return _publish(jobs, build_id, load_inputs, restore_unmatched, acknowledge_drafts)
    except Exception as exc:
        _execute(connection, "ROLLBACK TO graph_publish", {})
        if isinstance(exc, (CandidateError, CandidateUnconfirmed, ValueError)):
            raise BuildConflict from exc
        raise
