"""構築の対象の確認と実行条件。資格証明や接続先はクライアントから受け取らない。"""

import json
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Any

from pr_backend_core.oci_genai_regions import genai_endpoint

from app.clients import graph_limits
from app.clients.graph_config_store import _read_sql, _settings
from app.clients.graph_diff import diff_blocked, diff_state
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import (
    _execute,
    _execute_count,
    _fetch_one,
    _json_bind,
    _json_input_sizes,
    _with_tenant_bind,
)
from app.config import get_settings
from app.rag.graph_source_evidence import GRAPH_TEXT_FORM
from app.schemas.graph_jobs import BuildConfirmation, GraphBuild, GraphEstimate


@dataclass(frozen=True)
class Execution:
    generation: dict[str, Any] = field(repr=False)
    embedding: dict[str, Any] = field(repr=False)
    # 受付の条件。見積もりの後に変わったら構築を始めない（上限と設定の版を含む）。
    digest: str
    # 結果を決める条件。実行中に変わったら結果を使わない（上限と設定の版は含まない。#7062）。
    result_digest: str
    timeout_seconds: int = 3600

    def summary(self) -> dict[str, str]:
        return {
            "policy_digest": self.digest,
            "extraction_model": self.generation["model"],
            "embedding_model": self.embedding["model"],
        }


def _digest(value: list[Any]) -> str:
    return sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def execution(jobs: GraphJobs) -> Execution | None:
    settings = get_settings()
    revision, limits = graph_limits.policy(jobs.conn, settings)
    model = limits.generation_model
    embed = settings.oci_genai_embedding_model.strip()
    if not (model and embed and jobs.active):
        return None
    row = _fetch_one(jobs.conn, _read_sql(), _with_tenant_bind({"kb_id": jobs.kb_id}))
    if not row or not row["revision"]:
        return None
    config = _settings(row).config
    if config.extraction_model_ref not in (None, model) or config.embedding_model_ref not in (
        None,
        embed,
    ):
        return None
    if not all(graph_limits.prerequisites(jobs.conn)):
        return None
    generation = {
        "provider": "ocigenai",
        "credential_name": graph_limits.GRAPH_CREDENTIAL_NAME,
        "model": model,
        "chatRequest": graph_limits.chat_request(limits, 4000),
        "url": genai_endpoint(limits.generation_region) + "/20231130/actions/chat",
    }
    embedding = {**graph_limits.embedding_params(settings), "batch_size": 10}
    result = [
        jobs.kb_id,
        config.digest,
        generation,
        embedding,
        # 本文の渡し方が違う Graph に、差分を混ぜない（D-7423）。
        GRAPH_TEXT_FORM,
    ]
    return Execution(
        generation,
        embedding,
        _digest([*result, revision, limits.model_dump()]),
        _digest(result),
        limits.timeout_seconds,
    )


def preview(jobs: GraphJobs) -> GraphEstimate:
    """構築できないときも、設定済みのモデル名・対象の文字数・足りないものを返す（#7223）。"""
    settings = get_settings()
    policy = execution(jobs)
    estimate = jobs.preview(available=policy is not None)
    _, limits = graph_limits.policy(jobs.conn, settings)
    embed = settings.oci_genai_embedding_model.strip()
    estimate = estimate.model_copy(
        update={
            "extraction_model": limits.generation_model or None,
            "embedding_model": embed or None,
            "policy_digest": policy.digest if policy else None,
            "max_documents": limits.max_documents,
        }
    )
    if estimate.blocking_reason == "WORKER_UNAVAILABLE":
        estimate.missing = graph_limits.missing(
            graph_limits.prerequisites(jobs.conn), limits.generation_model, embed
        )
    if estimate.blocking_reason == "BUSY":
        # 画面が数秒ごとに読むので、数え直さずに受付時の記録を使う。
        latest = jobs.history(1, 0).items
        usage = latest[0].usage if latest else None
        if usage and usage.input_characters is not None:
            estimate.input_characters = usage.input_characters
            return estimate
    if not estimate.ready_count:
        return estimate
    documents, estimate.input_characters = graph_limits.inputs(jobs)
    if estimate.can_start:
        reason = graph_limits.blocked(jobs.conn, limits, documents, estimate.input_characters)
        if reason:
            estimate.can_start = False
            estimate.blocking_reason = reason
    return estimate


def prepare(jobs: GraphJobs, request: BuildConfirmation) -> tuple[GraphBuild, Execution | None]:
    policy = execution(jobs)
    approved = policy is not None and request.policy_digest == policy.digest
    build = jobs.enqueue(request, available=approved)
    if jobs.created_build_id != build.build_id:
        return build, None
    if not approved or not policy:
        raise BuildConflict
    if request.kind == "diff" and diff_blocked(
        diff_state(jobs),
        revision=request.config_revision,
        manifest=request.manifest_digest,
        result_digest=policy.result_digest,
    ):
        raise BuildConflict
    documents, characters = graph_limits.inputs(jobs)
    graph_limits.lock(jobs.conn)
    # 受付中にモデル、処理量上限を変更された見積もりを使わない。
    current = execution(jobs)
    if not current or current.digest != policy.digest:
        raise BuildConflict
    _, config = graph_limits.policy(jobs.conn, get_settings())
    reason = graph_limits.blocked(jobs.conn, config, documents, characters, build_id=build.build_id)
    if reason:
        raise BuildConflict(reason)
    _execute(
        jobs.conn,
        """UPDATE rag_kb_graph_builds SET usage_json=:payload
        WHERE knowledge_base_id=:kb AND build_id=:id AND state='QUEUED'""",
        {
            "kb": jobs.kb_id,
            "id": build.build_id,
            "payload": _json_bind(
                {
                    **policy.summary(),
                    "kind": request.kind,
                    # 差分は、同じ条件で作った Graph だけに反映できる。
                    "result_digest": policy.result_digest,
                    "input_characters": characters,
                    "document_count": documents,
                }
            ),
        },
        input_sizes=_json_input_sizes("payload"),
    )
    # 受付時の使用量を記録した後、履歴と同じ認可で応答を組み立てる。
    return jobs.get(build.build_id), policy


def fail_pending(jobs: GraphJobs, build_id: str) -> None:
    changed = _execute_count(
        jobs.conn,
        """UPDATE rag_kb_graph_builds SET state='FAILED',
        finished_at=SYSTIMESTAMP,error_code='START_FAILED'
        WHERE knowledge_base_id=:kb AND build_id=:id AND actor_uuid=:actor AND state='QUEUED'""",
        {"kb": jobs.kb_id, "id": build_id, "actor": jobs.actor},
    )
    if changed:
        jobs._event(build_id, "START_FAILED")


def reconcile(jobs: GraphJobs) -> tuple[GraphEstimate, str | None]:
    """再確認時に停止した実行枠を解放する。課金の可能性がある実行は再送しない。"""
    jobs._writing()
    active = _fetch_one(
        jobs.conn,
        """SELECT build_id,state FROM rag_kb_graph_builds
        WHERE knowledge_base_id=:kb AND ((state='QUEUED' AND
        created_at<=SYSTIMESTAMP-INTERVAL '5' MINUTE) OR
        (state IN ('RUNNING','CANCELLING') AND lease_until<=SYSTIMESTAMP))""",
        {"kb": jobs.kb_id},
    )
    if active:
        build_id = str(active["build_id"])
        if active["state"] == "QUEUED":
            if _execute_count(
                jobs.conn,
                """UPDATE rag_kb_graph_builds SET state='FAILED',
                finished_at=SYSTIMESTAMP,error_code='START_EXPIRED'
                WHERE knowledge_base_id=:kb AND build_id=:id AND state='QUEUED'""",
                {"kb": jobs.kb_id, "id": build_id},
            ):
                jobs._event(build_id, "START_EXPIRED")
        else:
            jobs.expire(build_id)
    # 専用接続がまだ使用中なら次の確認で再試行する。
    pending = _fetch_one(
        jobs.conn,
        """SELECT b.build_id FROM rag_kb_graph_builds b
        WHERE b.knowledge_base_id=:kb AND b.state IN ('STALE','CANCELLED','FAILED')
        AND b.actor_uuid=:actor AND b.graph_name IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM rag_kb_graph_build_events e WHERE e.knowledge_base_id=b.knowledge_base_id
          AND e.build_id=b.build_id AND e.step_code='CANDIDATE_RECLAIMED')
        ORDER BY b.finished_at DESC FETCH FIRST 1 ROW ONLY""",
        {"kb": jobs.kb_id, "actor": jobs.actor},
    )
    return preview(jobs), str(pending["build_id"]) if pending else None
