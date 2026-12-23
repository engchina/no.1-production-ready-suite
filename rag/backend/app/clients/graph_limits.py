"""処理量の予約は受付と同じトランザクションで行う。日次上限は UTC で区切る。"""

from typing import Any

import oracledb
from pr_backend_core.oci_genai_regions import SELECTABLE_GENAI_REGIONS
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
        max_daily_runs=100,
        max_documents=1000,
        max_characters=10_000_000,
        max_daily_characters=100_000_000,
        timeout_seconds=3600,
    )


def chat_request(config: GraphPolicy, max_tokens: int) -> dict[str, Any]:
    """Graph の抽出モデルへ送る `chatRequest`。推論の量 none は送らず、モデルの既定に任せる。"""
    effort = reasoning_effort_to_send(config.reasoning_effort)
    return {"maxTokens": max_tokens, **({"reasoningEffort": effort.upper()} if effort else {})}


def prerequisites(conn: OracleConnectionProtocol) -> tuple[bool, bool]:
    """（`RAG_OCI_CRED` があるか, 構築に要る Oracle の package を使えるか）。"""
    try:
        row = _fetch_one(
            conn,
            """SELECT (SELECT COUNT(*) FROM user_credentials
              WHERE credential_name=:credential) AS credentials,
          (SELECT COUNT(DISTINCT object_name) FROM all_objects
           WHERE object_type='PACKAGE' AND status='VALID'
           AND object_name IN ('DBMS_AI_GRAPHRAG','DBMS_LOCK')) AS packages FROM dual""",
            {"credential": GRAPH_CREDENTIAL_NAME},
        )
    except oracledb.DatabaseError:
        return False, False
    return bool(row and row["credentials"]), bool(row and row["packages"] == 2)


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
    credential, ready = prerequisites(conn)
    reasons = []
    if not ready:
        reasons.append("DATABASE_UNAVAILABLE")
    elif not credential:
        reasons.append("MISSING_CREDENTIAL")
    if not config.generation_model or not embed:
        reasons.append("MISSING_MODEL")
    return PolicyStatus(
        revision=revision,
        policy=config,
        generation_regions=list(SELECTABLE_GENAI_REGIONS),
        embedding_model=embed,
        embedding_region=settings.oci_genai_embedding_region,
        credential_configured=credential,
        database_ready=ready,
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


def available(
    conn: OracleConnectionProtocol, config: GraphPolicy, documents: int, characters: int
) -> bool:
    if not (0 < documents <= config.max_documents and 0 < characters <= config.max_characters):
        return False
    # 構築の枠はモデル利用が終わった時点で解放する。公開待ちは枠を使わない。
    row = _fetch_one(
        conn,
        """WITH day_start AS (
        SELECT FROM_TZ(CAST(TRUNC(SYS_EXTRACT_UTC(SYSTIMESTAMP)) AS TIMESTAMP),'UTC') AS boundary
        FROM dual)
        SELECT COUNT(CASE WHEN r.reserved_at>=d.boundary THEN 1 END) AS runs,
        NVL(SUM(CASE WHEN r.reserved_at>=d.boundary THEN r.input_characters ELSE 0 END),0) AS total,
        COUNT(CASE WHEN r.released_at IS NULL AND
        b.state IN ('QUEUED','RUNNING','CANCELLING')
        THEN 1 END) AS active
        FROM rag_global_graph_reservations r CROSS JOIN day_start d
        LEFT JOIN rag_kb_graph_builds b ON r.knowledge_base_id=b.knowledge_base_id
            AND r.build_id=b.build_id""",
        {},
    )
    return bool(
        row
        and _int_value(row["runs"]) < config.max_daily_runs
        and _int_value(row["active"]) < config.max_concurrent
        and _int_value(row["total"]) + characters <= config.max_daily_characters
    )


def reserve(
    conn: OracleConnectionProtocol,
    *,
    knowledge_base_id: str,
    build_id: str,
    documents: int,
    characters: int,
) -> None:
    lock(conn)
    revision, config = policy(conn, get_settings())
    if not available(conn, config, documents, characters):
        raise BuildConflict
    _execute(
        conn,
        """INSERT INTO rag_global_graph_reservations
       (knowledge_base_id,build_id,operation,revision,document_count,input_characters)
       VALUES (:kb,:job,'build',:rev,:docs,:chars)""",
        {
            "kb": knowledge_base_id,
            "job": build_id,
            "rev": revision,
            "docs": documents,
            "chars": characters,
        },
    )


def release(conn: OracleConnectionProtocol, *, knowledge_base_id: str, build_id: str) -> None:
    _execute(
        conn,
        """UPDATE rag_global_graph_reservations SET released_at=SYSTIMESTAMP
        WHERE knowledge_base_id=:kb AND build_id=:job AND released_at IS NULL""",
        {"kb": knowledge_base_id, "job": build_id},
    )
