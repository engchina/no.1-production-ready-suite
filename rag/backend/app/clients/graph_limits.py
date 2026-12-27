"""Graph の構築の共通設定と上限。上限は受付と同じトランザクションで確かめる。"""

from typing import Any, NamedTuple

import oracledb
from pr_backend_core.oci_genai_regions import SELECTABLE_GENAI_REGIONS, genai_endpoint
from pr_system_settings.model import reasoning_effort_to_send

from app.clients.graph_job_store import BuildConflict, GraphJobs, _graph_manifest_sql
from app.clients.oracle import (
    OracleConnectionProtocol,
    _execute,
    _fetch_one,
    _int_value,
    _json_bind,
    _json_input_sizes,
    _json_loads,
    _with_tenant_bind,
)
from app.config import Settings, get_settings
from app.rag.request_context import current_audit_request_context
from app.schemas.graph_jobs import Blocked, MissingRequirement
from app.schemas.graph_limits import GraphPolicy, PolicyStatus, PolicyUpdate

# DB の中の OCI 資格証明の固定名。運用設定の「Graph Credential」で作る（#7005）。
GRAPH_CREDENTIAL_NAME = "RAG_OCI_CRED"


class RegionNotSelectable(ValueError):
    """新しく選べない抽出先のリージョンへの変更。"""


def lock(conn: OracleConnectionProtocol) -> None:
    # 初回（設定行なし）も、複数のプロセスが同じ上限を同時に使えないようにする。
    try:
        _execute(conn, "LOCK TABLE rag_global_graph_policy IN EXCLUSIVE MODE WAIT 3", {})
    except oracledb.DatabaseError as exc:
        if getattr(exc.args[0], "code", None) in (54, 30006):
            raise BuildConflict from exc
        raise


def policy(conn: OracleConnectionProtocol, settings: Settings) -> tuple[int, GraphPolicy]:
    row = _fetch_one(
        conn, "SELECT revision,policy_json FROM rag_global_graph_policy WHERE policy_id=1", {}
    )
    if row:
        return _int_value(row["revision"]), GraphPolicy.model_validate(
            _json_loads(row["policy_json"])
        )
    return 0, GraphPolicy(
        generation_model=settings.graph_generation_model,
        generation_region=settings.graph_generation_region,
        max_concurrent=1,
        max_documents=1000,
        timeout_seconds=3600,
    )


def chat_request(config: GraphPolicy, max_tokens: int) -> dict[str, Any]:
    """Graph の抽出モデルへ送る `chatRequest`。推論の量 none は送らず、モデルの既定に任せる。"""
    effort = reasoning_effort_to_send(config.reasoning_effort)
    return {"maxTokens": max_tokens, **({"reasoningEffort": effort.upper()} if effort else {})}


def embedding_params(settings: Settings) -> dict[str, Any]:
    """Graph の構築と質問の埋め込みに使う、DB の中からの呼び出しの条件。"""
    return {
        "provider": "ocigenai",
        "credential_name": GRAPH_CREDENTIAL_NAME,
        "model": settings.oci_genai_embedding_model.strip(),
        "url": genai_endpoint(settings.oci_genai_embedding_region) + "/20231130/actions/embedText",
    }


class Prerequisites(NamedTuple):
    """構築に要るものがそろっているか。"""

    credential: bool
    packages: bool
    property_graph: bool
    # 差分を取り込む常駐のジョブ・トリガー・キュー（#7325）。
    dml_maintenance: bool


def prerequisites(conn: OracleConnectionProtocol) -> Prerequisites:
    """`RAG_OCI_CRED`・Oracle の package・システム権限の有無。"""
    try:
        row = _fetch_one(
            conn,
            """SELECT (SELECT COUNT(*) FROM user_credentials
              WHERE credential_name=:credential) AS credentials,
          (SELECT COUNT(DISTINCT object_name) FROM all_objects
           WHERE object_type='PACKAGE' AND status='VALID'
           AND object_name IN ('DBMS_AI_GRAPHRAG','DBMS_LOCK')) AS packages,
          (SELECT COUNT(*) FROM session_privs
           WHERE privilege='CREATE PROPERTY GRAPH') AS property_graph,
          (SELECT COUNT(DISTINCT privilege) FROM session_privs
           WHERE privilege IN ('CREATE JOB','CREATE TRIGGER')) AS system_privileges,
          (SELECT COUNT(DISTINCT object_name) FROM all_objects
           WHERE object_type='PACKAGE' AND owner='SYS'
           AND object_name IN ('DBMS_AQ','DBMS_AQADM')) AS queue_packages FROM dual""",
            {"credential": GRAPH_CREDENTIAL_NAME},
        )
    except oracledb.DatabaseError:
        return Prerequisites(False, False, False, False)
    if not row:
        return Prerequisites(False, False, False, False)
    return Prerequisites(
        bool(row["credentials"]),
        row["packages"] == 2,
        bool(row["property_graph"]),
        row["system_privileges"] == 2 and row["queue_packages"] == 2,
    )


def missing(
    ready: Prerequisites, generation_model: str, embedding_model: str
) -> list[MissingRequirement]:
    """構築に足りないもの。設定画面と、ナレッジベースの「構築」が同じ理由を出す（#7223）。"""
    reasons: list[MissingRequirement] = []
    if not ready.packages:
        reasons.append("DATABASE_UNAVAILABLE")
    else:
        if not ready.property_graph:
            reasons.append("MISSING_PROPERTY_GRAPH_PRIVILEGE")
        if not ready.dml_maintenance:
            reasons.append("MISSING_DML_MAINTENANCE_PRIVILEGE")
        if not ready.credential:
            reasons.append("MISSING_CREDENTIAL")
    if not generation_model or not embedding_model:
        reasons.append("MISSING_MODEL")
    return reasons


def status(conn: OracleConnectionProtocol, change: PolicyUpdate | None = None) -> PolicyStatus:
    if change:
        lock(conn)
    settings = get_settings()
    revision, config = policy(conn, settings)
    if change:
        actor = current_audit_request_context().user_uuid
        if change.revision != revision or not actor:
            raise BuildConflict
        selected = change.policy.generation_region
        # 保存済みの東京を保つ保存は許し、東京への新しい変更だけを拒む（#4417 と同じ扱い）。
        if selected not in SELECTABLE_GENAI_REGIONS and selected != config.generation_region:
            raise RegionNotSelectable
        config = change.policy
        revision += 1
        _execute(
            conn,
            """MERGE INTO rag_global_graph_policy g USING dual ON (g.policy_id=1)
            WHEN MATCHED THEN UPDATE SET revision=:rev,policy_json=:payload,
                updated_by=:actor,updated_at=SYSTIMESTAMP
            WHEN NOT MATCHED THEN INSERT (policy_id,revision,policy_json,updated_by)
                VALUES(1,:rev,:payload,:actor)""",
            {
                "rev": revision,
                "payload": _json_bind(config.model_dump(mode="json")),
                "actor": actor,
            },
            input_sizes=_json_input_sizes("payload"),
        )
    embed = settings.oci_genai_embedding_model.strip()
    ready = prerequisites(conn)
    reasons = missing(ready, config.generation_model, embed)
    return PolicyStatus(
        revision=revision,
        policy=config,
        generation_regions=list(SELECTABLE_GENAI_REGIONS),
        embedding_model=embed,
        embedding_region=settings.oci_genai_embedding_region,
        credential_configured=ready.credential,
        database_ready=ready.packages and ready.property_graph and ready.dml_maintenance,
        can_start=not reasons,
        reasons=reasons,
    )


def inputs(jobs: GraphJobs) -> tuple[int, int]:
    # 同じ正本の重複を除き、派生チャンクを含む読み取り量を保守的に見積もる。
    row = _fetch_one(
        jobs.conn,
        f"""WITH inputs AS ({_graph_manifest_sql()})
        SELECT (SELECT COUNT(DISTINCT member_id) FROM inputs) AS docs,
            (SELECT NVL(SUM(LENGTH(c.chunk_text)),0)
        FROM rag_chunks c JOIN (SELECT DISTINCT source_id,chunk_set_id FROM inputs
            WHERE member_id IS NOT NULL) v
            ON v.source_id=c.document_id AND v.chunk_set_id=c.chunk_set_id
        WHERE DECODE(c.tenant_id_hash,:tenant,1,0)=1) AS chars FROM dual""",
        _with_tenant_bind({"kb": jobs.kb_id})
        | {"tenant": current_audit_request_context().tenant_id_hash},
    )
    if not row:
        raise BuildConflict
    return _int_value(row["docs"]), _int_value(row["chars"])


def blocked(
    conn: OracleConnectionProtocol,
    config: GraphPolicy,
    documents: int,
    characters: int,
    *,
    build_id: str | None = None,
) -> Blocked | None:
    """上限で構築できない理由。収まれば None。`build_id` は、受付中で数えない自分の構築。"""
    if documents <= 0 or characters <= 0:
        return "EMPTY"
    if documents > config.max_documents:
        return "DOCUMENT_LIMIT"
    # 構築の枠はモデル利用が終わった時点で解放する。
    row = _fetch_one(
        conn,
        """SELECT COUNT(*) AS active FROM rag_kb_graph_builds
        WHERE state IN ('QUEUED','RUNNING','CANCELLING')
        AND (:build_id IS NULL OR build_id<>:build_id)""",
        {"build_id": build_id},
    )
    if row and _int_value(row["active"]) < config.max_concurrent:
        return None
    return "CONCURRENCY_LIMIT"
