"""Graph 実機確認用。専用プロセスから asyncio.run(check(generation, embedding)) で実行する。

モデル呼び出しが発生する。接続先とモデル設定は開発環境から渡す。
業務表は作成・変更せず、合成データを一時的な専用の表に格納する。
"""

import re
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, closing, contextmanager
from typing import Any
from unittest.mock import patch
from uuid import uuid4

from app.clients import graph_build_inputs, graph_candidate_cleanup, graph_job_store
from app.clients.graph_build_schema import GRAPH_BUILD_SCHEMA
from app.clients.graph_job_store import BuildConflict, GraphJobs
from app.clients.oracle import OracleClient
from app.rag import graph_build_worker
from app.rag.graph_build_config import GraphBuildConfig, GraphDisplayConfig
from app.rag.oracle_schema import split_sql_statements
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.graph_config import GraphConfigData
from app.schemas.graph_jobs import BuildConfirmation

_TABLES = {
    "knowledge_bases": "knowledge_base_id VARCHAR2(64) PRIMARY KEY, status VARCHAR2(20)",
    "documents": """document_id VARCHAR2(64),content_sha256 CHAR(64),status VARCHAR2(20),
        duplicate_of_document_id VARCHAR2(64),superseded_by_document_id VARCHAR2(64)""",
    "document_knowledge_bases": "document_id VARCHAR2(64),knowledge_base_id VARCHAR2(64)",
    "document_recipes": "document_id VARCHAR2(64),recipe_id VARCHAR2(64)",
    "chunk_sets": """document_id VARCHAR2(64),recipe_id VARCHAR2(64),chunk_set_id VARCHAR2(64),
        status VARCHAR2(20),is_active NUMBER, chunk_count NUMBER""",
    "chunks": """document_id VARCHAR2(64),chunk_set_id VARCHAR2(64),chunk_id VARCHAR2(64),
        chunk_index NUMBER,chunk_text CLOB,metadata_json JSON""",
}


@contextmanager
def isolated(conn: Any, tenant: str, actor: str) -> Iterator[str]:
    prefix = "RAG_T" + uuid4().hex[:12].upper() + "_"
    created = []

    def rewrite(fn: Callable[..., Any]) -> Callable[..., Any]:
        def invoke(c: Any, sql: str, *args: Any, **kwargs: Any) -> Any:
            return fn(c, re.sub(r"rag_(?!g_)", prefix, sql, flags=re.I), *args, **kwargs)

        return invoke

    with ExitStack() as stack, conn.cursor() as cur:
        for module in (graph_build_inputs, graph_job_store, graph_candidate_cleanup):
            for attr in ("_fetch_one", "_fetch_all", "_execute", "_execute_count"):
                if hasattr(module, attr):
                    stack.enter_context(patch.object(module, attr, rewrite(getattr(module, attr))))
        try:
            for table, columns in _TABLES.items():
                cur.execute(f"CREATE TABLE {prefix}{table} ({columns},tenant_id_hash CHAR(64))")
                created.append(prefix + table)
            for sql in split_sql_statements(GRAPH_BUILD_SCHEMA):
                statement = re.sub(r"rag_(?!g_)", prefix, sql, flags=re.I)
                cur.execute(statement)
                match = re.search(r"CREATE TABLE (\w+)", statement, re.I)
                if match:
                    created.append(match[1])
            cur.execute(f"INSERT INTO {prefix}knowledge_bases VALUES ('A','ACTIVE',:1)", [tenant])
            settings = GraphConfigData(
                config=GraphBuildConfig(schema_version=1, mode="automatic"),
                display=GraphDisplayConfig(),
                revision=1,
                display_revision=0,
            )
            cur.execute(
                f"""INSERT INTO {prefix}kb_graph_configs
                (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
                VALUES ('A',1,:1,JSON(:2),:3)""",
                [settings.config.digest, settings.model_dump_json(), actor],
            )
            for key, text in (
                ("a", "合成部署 A の担当者は合成人物 B です。"),
                ("b", "合成人物 B は合成製品 C を担当しています。"),
            ):
                cur.execute(
                    f"""INSERT INTO {prefix}documents
                 VALUES (:1,RPAD('x',64,'x'),'INDEXED',NULL,NULL,:2)""",
                    [key, tenant],
                )
                cur.execute(
                    f"INSERT INTO {prefix}document_knowledge_bases VALUES (:1,'A',:2)",
                    [key, tenant],
                )
                cur.execute(
                    f"INSERT INTO {prefix}document_recipes VALUES (:1,:2,:3)", [key, key, tenant]
                )
                cur.execute(
                    f"""INSERT INTO {prefix}chunk_sets
                 VALUES (:1,:2,:3,'INDEXED',1,1,:4)""",
                    [key, key, key, tenant],
                )
                cur.execute(
                    f"""INSERT INTO {prefix}chunks
                 VALUES (:1,:2,:3,1,:4,JSON('{{}}'),:5)""",
                    [key, key, key, text, tenant],
                )
            conn.commit()
            yield prefix
        finally:
            conn.rollback()
            for name in reversed(created):
                cur.execute(f"DROP TABLE {name} PURGE")


async def check(generation: Mapping[str, Any], embedding: Mapping[str, Any]) -> None:
    tenant, actor = "a" * 64, "actor"
    scope = AuditRequestContext(
        user_uuid=actor, tenant_id_hash=tenant, allowed_knowledge_base_ids=frozenset({"A"})
    )
    context = set_audit_request_context(scope)

    async def authorize() -> bool:
        return True

    try:
        with (
            closing(OracleClient().open_dedicated_connection()) as conn,
            isolated(conn, tenant, actor),
        ):
            jobs = GraphJobs(conn, "A", write=True)
            estimate = jobs.preview(available=True)
            assert estimate.can_start and estimate.ready_count == 2
            job = jobs.enqueue(
                BuildConfirmation(
                    request_key="check",
                    manifest_digest=estimate.manifest_digest,
                    config_revision=1,
                    generation=0,
                ),
                available=True,
            )
            conn.commit()
            versions: dict[tuple[str, str], int] = {}

            def inspect(c: Any, *, load_inputs: Callable[..., Any], **keys: str) -> None:
                """抽出の結果を確かめてから公開を断り、一時的な表だけで終える。"""
                versions.update(load_inputs(c, **keys).versions)
                raise BuildConflict

            try:
                with patch.object(graph_build_worker, "publish", inspect):
                    result = await graph_build_worker.run_graph_build(
                        "A",
                        job.build_id,
                        generation=generation,
                        embedding=embedding,
                        authorize=authorize,
                        lease_seconds=30,
                    )
                assert result.error_code == "PUBLISH_FAILED", result.state
                assert versions == {("a", "a"): 1, ("b", "b"): 1}
            finally:
                graph_candidate_cleanup.reclaim_candidate(
                    conn, tenant_id_hash=tenant, knowledge_base_id="A", build_id=job.build_id
                )
    finally:
        reset_audit_request_context(context)
