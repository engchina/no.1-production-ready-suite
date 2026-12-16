"""正式な全件構築とは別に、利用者が指定した少数の文書だけを読み直す。"""

import json
from collections import Counter
from dataclasses import dataclass
from hashlib import sha256

from pr_backend_core.api import paginate
from rag_parser_core.extraction import is_derived_content

from app.clients.graph_build_inputs import GraphInputs
from app.clients.graph_config_store import _read_sql, _settings
from app.clients.graph_dispatch import Execution, execution
from app.clients.graph_job_store import BuildConflict, GraphJobs, _graph_manifest_sql
from app.clients.oracle import (
    _document_chunk_view_from_row,
    _fetch_all,
    _fetch_one,
    _int_value,
    _with_tenant_bind,
)
from app.rag.graph_build_config import GraphBuildConfig
from app.schemas.common import Page
from app.schemas.document import DocumentChunkView
from app.schemas.graph_trials import EstimateRequest, TrialDocument, TrialEstimate


@dataclass(frozen=True)
class TrialInputs:
    estimate: TrialEstimate
    policy: Execution
    inputs: GraphInputs


def documents(jobs: GraphJobs, limit: int, offset: int) -> Page[TrialDocument]:
    sql = f"""WITH members AS ({_graph_manifest_sql()})
        SELECT DISTINCT m.member_id AS document_id,d.file_name AS title
        FROM members m JOIN rag_documents d ON d.document_id=m.member_id
        JOIN rag_knowledge_bases k ON k.knowledge_base_id=:kb
            AND DECODE(d.tenant_id_hash,k.tenant_id_hash,1,0)=1
        WHERE m.chunk_set_id IS NOT NULL"""
    binds = _with_tenant_bind({"kb": jobs.kb_id})
    count = _fetch_one(jobs.conn, f"SELECT COUNT(*) AS n FROM ({sql})", binds)
    rows = _fetch_all(
        jobs.conn,
        sql
        + """
        ORDER BY document_id OFFSET :off ROWS FETCH NEXT :lim ROWS ONLY""",
        binds | {"off": offset, "lim": limit},
    )
    return paginate(
        [TrialDocument.model_validate(r) for r in rows],
        total=_int_value(count["n"]) if count else 0,
        offset=offset,
        limit=limit,
    )


def _select(rows: list[dict[str, object]], ids: list[str]) -> tuple[list[DocumentChunkView], bool]:
    # 各文書の先頭から順に一つずつ取り、長い文書だけで予算を使わない。
    groups: dict[str, list[DocumentChunkView]] = {i: [] for i in ids}
    sampled = False
    for row in rows:
        key = str(row["member_id"])
        if key not in groups or not row["chunk_text"]:
            raise BuildConflict
        chunk = _document_chunk_view_from_row(row)
        if (
            chunk.metadata.setdefault("chunk_set_id", str(row["chunk_set_id"]))
            != row["chunk_set_id"]
        ):
            raise BuildConflict
        if is_derived_content(chunk.content_kind, chunk.metadata):
            continue
        groups[key].append(chunk)
        sampled |= len(groups[key]) > 4 or _int_value(row["available_count"]) > 32
    result = []
    remaining = 12000
    for i in range(4):
        for values in groups.values():
            if len(values) <= i:
                if i == 0:
                    raise BuildConflict
                continue
            chunk = values[i]
            if len(chunk.text) > remaining:
                if i == 0:
                    raise BuildConflict
                sampled = True
                continue
            remaining -= len(chunk.text)
            result.append(chunk)
    if len({c.document_id for c in result}) != len(ids):
        raise BuildConflict
    return result, sampled


def load(jobs: GraphJobs, request: EstimateRequest) -> TrialInputs:
    policy = execution(jobs, trial=request.operation)
    if not policy:
        raise BuildConflict
    row = _fetch_one(jobs.conn, _read_sql(), _with_tenant_bind({"kb_id": jobs.kb_id}))
    if not row:
        raise BuildConflict
    settings = _settings(row)
    tenant = str(row["tenant_id_hash"]) if row["tenant_id_hash"] else None
    ids = request.document_ids
    binds = {f"doc_{i}": key for i, key in enumerate(ids)}
    placeholders = ",".join(":" + name for name in binds)
    rows = _fetch_all(
        jobs.conn,
        f"""WITH members AS ({_graph_manifest_sql()}), samples AS (
        SELECT m.member_id,c.document_id,c.chunk_set_id,c.chunk_id,c.chunk_index,
            c.chunk_text,c.metadata_json,COUNT(*) OVER(PARTITION BY m.member_id) available_count,
            ROW_NUMBER() OVER(PARTITION BY m.member_id
                ORDER BY c.chunk_index,c.chunk_set_id,c.chunk_id) rn
        FROM members m JOIN rag_chunks c
            ON m.source_id=c.document_id AND m.chunk_set_id=c.chunk_set_id
        WHERE m.member_id IN ({placeholders}) AND DECODE(c.tenant_id_hash,:tenant,1,0)=1)
        SELECT * FROM samples WHERE rn<=32 ORDER BY member_id,rn""",
        _with_tenant_bind({"kb": jobs.kb_id, "tenant": tenant, **binds}),
    )
    chunks, sampled = _select(rows, ids)
    config = settings.config
    if request.operation == "suggestions":
        config = GraphBuildConfig(schema_version=1, mode="automatic", language=config.language)
    versions = Counter((c.document_id, str(c.metadata["chunk_set_id"])) for c in chunks)
    fingerprint = [
        jobs.kb_id,
        jobs.actor,
        tenant,
        policy.digest,
        "suggestions-v1" if request.operation == "suggestions" else "previews-v1",
        request.model_dump(),
        settings.revision,
        [[c.document_id, c.metadata["chunk_set_id"], c.chunk_id, c.text] for c in chunks],
    ]
    estimate = TrialEstimate(
        **request.model_dump(),
        chunk_count=len(chunks),
        characters=sum(len(c.text) for c in chunks),
        sampled=sampled,
        config_revision=settings.revision,
        extraction_model=policy.generation["model"],
        embedding_model=policy.embedding["model"] if request.operation == "previews" else None,
        digest=sha256(json.dumps(fingerprint, ensure_ascii=False).encode()).hexdigest(),
    )
    return TrialInputs(estimate, policy, GraphInputs(tenant, dict(versions), chunks, config))
