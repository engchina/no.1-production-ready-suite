"""Graph の削除で消える物と残る物、消した版の回収を実 DB で確かめる。

決定 D-7167（rag/docs/decisions/D-7167-graph-delete.md）を守る。
"""

from dataclasses import replace
from typing import Any
from uuid import uuid4

import pytest

from app.clients.graph_delete import delete_graph
from app.clients.graph_job_store import GraphJobs
from app.clients.graph_retention import pending
from app.clients.oracle import OracleClient, OracleConnectionProtocol, _execute, _fetch_one
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)


class _Rollback(Exception):
    pass


async def test_deletion_keeps_history_and_a_rebuilt_graph_is_not_reclaimed(oracle_db: None) -> None:
    db = OracleClient()
    kb = (await db.create_knowledge_base(name=uuid4().hex)).id
    seen: dict[str, Any] = {}

    def published(conn: OracleConnectionProtocol, build: str, generation: int) -> None:
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_builds
            (knowledge_base_id,build_id,request_key,config_revision,manifest_digest,
            expected_generation,actor_uuid,state,finished_at,graph_name,usage_json)
            VALUES (:kb,:build,:build,1,:digest,:gen,'fixture','PUBLISHED',SYSTIMESTAMP,:build,
            JSON('{"document_count":1,"member_digests":{"a":"b"}}'))""",
            {"kb": kb, "build": build, "digest": "0" * 64, "gen": generation},
        )

    def count(conn: OracleConnectionProtocol, table: str) -> int:
        row = _fetch_one(
            conn,
            f"SELECT COUNT(*) AS n FROM rag_kb_graph_{table} WHERE knowledge_base_id=:kb",
            {"kb": kb},
        )
        assert row
        return int(str(row["n"]))

    def check(conn: OracleConnectionProtocol) -> None:
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_configs
            (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
            VALUES (:kb,1,:digest,JSON('{}'),'fixture')""",
            {"kb": kb, "digest": "0" * 64},
        )
        published(conn, "old", 0)
        head = """INSERT INTO rag_kb_graph_heads
            (knowledge_base_id,build_id,generation,publisher_uuid)
            VALUES (:kb,:build,1,'fixture')"""
        _execute(conn, head, {"kb": kb, "build": "old"})
        for node in (1, 2):
            _execute(
                conn,
                """INSERT INTO rag_kb_graph_nodes (knowledge_base_id,build_id,node_id,node_json)
                VALUES (:kb,'old',:node,JSON('{}'))""",
                {"kb": kb, "node": node},
            )
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_edges
            (knowledge_base_id,build_id,edge_id,source_id,target_id,edge_json)
            VALUES (:kb,'old',1,1,2,JSON('{}'))""",
            {"kb": kb},
        )
        seen["targets"] = delete_graph(GraphJobs(conn, kb, write=True))
        seen["left"] = {t: count(conn, t) for t in ("heads", "nodes", "edges", "builds", "configs")}
        seen["usage"] = _fetch_one(
            conn,
            """SELECT JSON_VALUE(usage_json,'$.document_count') AS documents,
            JSON_VALUE(usage_json,'$.member_digests.a') AS member
            FROM rag_kb_graph_builds WHERE knowledge_base_id=:kb""",
            {"kb": kb},
        )
        # 世代は 1 から数え直すので、消した版と作り直した版は受付時の世代が同じになる。
        published(conn, "new", 0)
        _execute(conn, head, {"kb": kb, "build": "new"})
        seen["pending"] = {row.build for row in pending(conn, None) if row.kb == kb}
        raise _Rollback

    # 統合テストの共通の context には利用者が付かない。Graph の操作は利用者を必要とする。
    token = set_audit_request_context(
        replace(current_audit_request_context(), user_uuid=uuid4().hex)
    )
    try:
        with pytest.raises(_Rollback):
            await db._run_transaction(check)
    finally:
        reset_audit_request_context(token)
        await db._run_transaction(
            lambda c: _execute(
                c, "DELETE FROM rag_knowledge_bases WHERE knowledge_base_id=:kb", {"kb": kb}
            )
        )
    assert [(t.build, t.objects) for t in seen["targets"]] == [("old", True)]
    assert seen["left"] == {"heads": 0, "nodes": 0, "edges": 0, "builds": 1, "configs": 1}
    assert seen["usage"] == {"documents": "1", "member": None}
    assert seen["pending"] == {"old"}
