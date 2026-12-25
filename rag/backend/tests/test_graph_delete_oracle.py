"""Graph を削除して作り直した後も、訂正の引き継ぎが正しい前の版を選ぶことを実 DB で確かめる。

決定 D-7167（rag/docs/decisions/D-7167-graph-delete.md）を守る。
"""

from dataclasses import replace
from typing import Any
from uuid import uuid4

import pytest

from app.clients import graph_rematch
from app.clients.graph_authorized import AuthorizedGraph
from app.clients.graph_job_store import GraphJobs
from app.clients.oracle import OracleClient, OracleConnectionProtocol, _execute
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)


class _Rollback(Exception):
    pass


async def test_previous_version_is_never_a_deleted_one(
    oracle_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = OracleClient()
    seen: list[str] = []

    def read(*_: object, previous_build: str | None = None, **__: Any) -> AuthorizedGraph:
        if previous_build:
            seen.append(previous_build)
        return AuthorizedGraph((), (), True)

    monkeypatch.setattr(graph_rematch, "_read", read)
    kb = (await db.create_knowledge_base(name=uuid4().hex)).id

    def check(conn: OracleConnectionProtocol) -> None:
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_configs
            (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
            VALUES (:kb,1,:digest,JSON('{}'),'fixture')""",
            {"kb": kb, "digest": "0" * 64},
        )
        # 削除で世代は 1 に戻るので、削除した版と今の第 1 版の受付時の世代は同じになる。
        # 選ぶ順に左右されないよう、削除した版を今の版の前後に置く。
        for build, generation in (("a", 0), ("m", 0), ("z", 0), ("next", 1)):
            _execute(
                conn,
                """INSERT INTO rag_kb_graph_builds
                (knowledge_base_id,build_id,request_key,config_revision,manifest_digest,
                expected_generation,actor_uuid,state,finished_at)
                VALUES (:kb,:build,:build,1,:digest,:gen,'fixture','PUBLISHED',SYSTIMESTAMP)""",
                {"kb": kb, "build": build, "digest": "0" * 64, "gen": generation},
            )
        jobs = GraphJobs(conn, kb, write=True)
        for build in ("a", "z"):
            jobs._event(build, "GRAPH_DELETED")
        _execute(
            conn,
            """INSERT INTO rag_kb_graph_heads
            (knowledge_base_id,build_id,generation,publisher_uuid)
            VALUES (:kb,'next',2,'fixture')""",
            {"kb": kb},
        )
        graph_rematch._match(jobs, set(), None, inspect=True)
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
    assert seen == ["m"]
