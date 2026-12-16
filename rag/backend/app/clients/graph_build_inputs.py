"""Graph 構築と公開の両方で、同じ KB の全原文と設定を再照合する。"""

from collections import Counter
from dataclasses import dataclass

from rag_parser_core.extraction import is_derived_content

from app.clients.graph_config_store import _settings
from app.clients.graph_job_store import BuildConflict, GraphJobs, _graph_manifest_sql
from app.clients.oracle import (
    OracleConnectionProtocol,
    _document_chunk_view_from_row,
    _fetch_all,
    _fetch_one,
    _int_value,
    _oracle_knowledge_base_access_predicate_sql,
    _with_tenant_bind,
)
from app.rag.graph_build_config import GraphBuildConfig
from app.schemas.document import DocumentChunkView
from app.schemas.graph_jobs import GraphEstimate, estimate


@dataclass(frozen=True)
class GraphInputs:
    tenant_id_hash: str | None
    versions: dict[tuple[str, str], int]
    chunks: list[DocumentChunkView]
    config: GraphBuildConfig


def _originals(
    rows: list[dict[str, object]], expected: dict[tuple[str, str], int]
) -> tuple[dict[tuple[str, str], int], list[DocumentChunkView]]:
    # 件数は派生分も含む。全行を検査してから、抽出には原文だけを渡す。
    counts: Counter[tuple[str, str]] = Counter()
    originals: Counter[tuple[str, str]] = Counter()
    chunks = []
    for row in rows:
        key = str(row["document_id"]), str(row["chunk_set_id"])
        counts[key] += 1
        if not row["chunk_text"]:
            raise BuildConflict
        chunk = _document_chunk_view_from_row(row)
        if chunk.metadata.setdefault("chunk_set_id", key[1]) != key[1]:
            raise BuildConflict
        if is_derived_content(chunk.content_kind, chunk.metadata):
            continue
        originals[key] += 1
        chunks.append(chunk)
    if not expected or counts != expected or originals.keys() != expected.keys():
        raise BuildConflict
    return dict(originals), chunks


class ReviewOutdated(BuildConflict):
    """公開待ちのまま現在の対象または設定の版と一致しないことを再確認した。"""


def _check_review(jobs: GraphJobs, build_id: str, observed: GraphEstimate) -> None:
    # 索引作成中や確認中の取り消しは再構築が必要とは限らない。
    if observed.blocked_document_ids:
        return
    latest = GraphJobs(jobs.conn, jobs.kb_id).preview()
    if (
        latest.blocked_document_ids
        or latest.manifest_digest != observed.manifest_digest
        or not latest.config_revision
    ):
        return
    # 公開待ち以外や権限を失った場合に旧版の差を判別させない。
    task = _fetch_one(
        jobs.conn,
        f"""SELECT b.manifest_digest,b.config_revision,b.expected_generation
            FROM rag_kb_graph_builds b
            JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
            WHERE b.knowledge_base_id=:kb AND b.build_id=:id AND b.state='REVIEW'
              AND k.status='ACTIVE' AND {_oracle_knowledge_base_access_predicate_sql(alias="k")}""",
        _with_tenant_bind({"kb": jobs.kb_id, "id": build_id}),
    )
    if task and (
        latest.manifest_digest != task["manifest_digest"]
        or latest.config_revision > _int_value(task["config_revision"])
        or latest.generation > _int_value(task["expected_generation"])
    ):
        raise ReviewOutdated


def load_graph_inputs(
    connection: OracleConnectionProtocol,
    *,
    knowledge_base_id: str,
    build_id: str,
    lease_token: str | None = None,
) -> GraphInputs:
    """実行はリース所有者のみ。公開時は別の管理者も現在の権限で全件を読む。"""
    jobs = GraphJobs(connection, knowledge_base_id)
    binds = _with_tenant_bind({"kb": knowledge_base_id})
    condition = "b.state='REVIEW'"
    if lease_token is not None:
        condition = """b.state='RUNNING' AND b.lease_token=:token
              AND b.lease_until>SYSTIMESTAMP AND b.actor_uuid=:actor"""
    task = _fetch_one(
        connection,
        f"""SELECT k.tenant_id_hash,b.manifest_digest,b.expected_generation,
                     c.revision,c.config_json,c.config_digest
            FROM rag_kb_graph_builds b
            JOIN rag_knowledge_bases k ON k.knowledge_base_id=b.knowledge_base_id
            JOIN rag_kb_graph_configs c ON c.knowledge_base_id=b.knowledge_base_id
                AND c.revision=b.config_revision
            WHERE b.knowledge_base_id=:kb AND b.build_id=:id AND {condition}
              AND k.status='ACTIVE' AND {_oracle_knowledge_base_access_predicate_sql(alias="k")}""",
        binds | {"id": build_id, "actor": jobs.actor, "token": lease_token},
    )
    if not task:
        raise BuildConflict
    settings = _settings(task)
    tenant = str(task["tenant_id_hash"]) if task["tenant_id_hash"] is not None else None
    manifest = _fetch_all(connection, _graph_manifest_sql(), binds)
    snapshot = estimate(
        knowledge_base_id,
        manifest,
        revision=settings.revision,
        generation=_int_value(task["expected_generation"]),
        busy=False,
        available=True,
    )
    if not snapshot.can_start or snapshot.manifest_digest != task["manifest_digest"]:
        if lease_token is None:
            _check_review(jobs, build_id, snapshot)
        raise BuildConflict
    expected = {
        (str(r["source_id"]), str(r["chunk_set_id"])): _int_value(r["chunk_count"])
        for r in manifest
    }
    rows = _fetch_all(
        connection,
        f"""WITH inputs AS ({_graph_manifest_sql()})
        SELECT c.document_id,c.chunk_set_id,c.chunk_id,c.chunk_index,c.chunk_text,c.metadata_json
        FROM rag_chunks c JOIN (SELECT DISTINCT source_id,chunk_set_id FROM inputs
            WHERE member_id IS NOT NULL) v
            ON v.source_id=c.document_id AND v.chunk_set_id=c.chunk_set_id
        WHERE DECODE(c.tenant_id_hash,:tenant,1,0)=1
        ORDER BY c.document_id,c.chunk_set_id,c.chunk_index,c.chunk_id""",
        binds | {"tenant": tenant},
    )
    versions, chunks = _originals(rows, expected)
    current = GraphJobs(connection, knowledge_base_id).preview()
    if (
        current.config_revision != settings.revision
        or current.generation != snapshot.generation
        or current.manifest_digest != snapshot.manifest_digest
    ):
        if lease_token is None:
            _check_review(jobs, build_id, current)
        raise BuildConflict
    return GraphInputs(tenant, versions, chunks, settings.config)
