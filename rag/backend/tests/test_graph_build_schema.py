"""D-6494 の構築単位と公開版の境界を守る。"""

from uuid import uuid4

import oracledb
import pytest

from app.clients.graph_build_schema import GRAPH_BUILD_SCHEMA
from app.clients.oracle import OracleClient, OracleConnectionProtocol, _execute, _fetch_one
from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from app.rag.system_schema import MANAGED_INDEXES, MANAGED_TABLES


def test_graph_build_migration_only_adds_empty_objects() -> None:
    """D-6494。移行で既存文書を更新したり構築要求を登録したりしない。"""
    section = next(
        s for s in oracle_schema_migration_sections() if s.name == "20261216_6494_graph_builds"
    )
    assert section.data_step is None
    assert not section.destructive_note
    assert len(split_sql_statements(section.sql)) == 1
    for stmt in split_sql_statements(GRAPH_BUILD_SCHEMA):
        kind, name, *_ = stmt.upper().removeprefix("CREATE ").removeprefix("UNIQUE ").split()
        assert kind in ("TABLE", "INDEX")
        assert name in (MANAGED_TABLES if kind == "TABLE" else MANAGED_INDEXES)
        assert name in section.sql
    assert "RAG_CHUNKS" not in GRAPH_BUILD_SCHEMA.upper()
    assert "RAG_WIKI_" not in GRAPH_BUILD_SCHEMA.upper()


@pytest.mark.usefixtures("oracle_db")
async def test_graph_publication_is_scoped_to_one_kb_and_completed_build() -> None:
    """D-6494。同じ要求キーは別の KB で使えるが、公開する版は共有しない。"""

    def check(conn: OracleConnectionProtocol) -> None:
        a, b = uuid4().hex, uuid4().hex
        build = """INSERT INTO rag_kb_graph_builds
            (knowledge_base_id,build_id,request_key,config_revision,manifest_digest,
             expected_generation,actor_uuid)
            VALUES (:kb,:job,:req,1,:digest,0,'actor')"""
        publish = """INSERT INTO rag_kb_graph_heads
            (knowledge_base_id,build_id,generation,publisher_uuid) VALUES (:kb,:job,1,'actor')"""
        try:
            for kb in (a, b):
                params = {"kb": kb, "job": kb, "req": "request", "digest": "a" * 64}
                _execute(
                    conn,
                    """INSERT INTO rag_knowledge_bases
                    (knowledge_base_id,tenant_id_hash,name) VALUES (:kb,:kb,:kb)""",
                    params,
                )
                _execute(
                    conn,
                    """INSERT INTO rag_kb_graph_configs
                    (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
                    VALUES (:kb,1,:digest,JSON('{}'),'actor')""",
                    params,
                )
                _execute(conn, build, params)
            candidate = {"kb": a, "job": a}
            _execute(
                conn,
                """INSERT INTO rag_kb_graph_configs
                   (knowledge_base_id,revision,config_digest,config_json,actor_uuid)
                   VALUES (:kb,2,:digest,JSON('{}'),'actor')""",
                {"kb": b, "digest": "b" * 64},
            )
            with pytest.raises(oracledb.IntegrityError, match="ORA-02291"):
                _execute(
                    conn,
                    """UPDATE rag_kb_graph_builds SET config_revision=2
                    WHERE knowledge_base_id=:kb AND build_id=:job""",
                    candidate,
                )
            for change in (
                "state='INVALID'",
                "state='RUNNING'",
                "lease_token='orphan'",
                "reserved_amount=-1,currency='USD'",
                "actual_amount=-1,currency='USD'",
                "reserved_amount=1",
            ):
                with pytest.raises(oracledb.IntegrityError, match="ORA-02290"):
                    _execute(
                        conn,
                        f"""UPDATE rag_kb_graph_builds SET {change}
                        WHERE knowledge_base_id=:kb AND build_id=:job""",
                        candidate,
                    )
            with pytest.raises(oracledb.IntegrityError, match="ORA-02291"):
                _execute(conn, publish, candidate)
            retry = {"kb": a, "job": "retry", "req": "new", "digest": "a" * 64}
            with pytest.raises(oracledb.IntegrityError, match="ORA-00001"):
                _execute(conn, build, retry)
            _execute(
                conn,
                """UPDATE rag_kb_graph_builds SET state='PUBLISHED',
                finished_at=SYSTIMESTAMP WHERE knowledge_base_id=:kb AND build_id=:job""",
                candidate,
            )
            with pytest.raises(oracledb.IntegrityError, match="ORA-02291"):
                _execute(conn, publish, {"kb": b, "job": a})
            _execute(conn, publish, candidate)
            with pytest.raises(oracledb.IntegrityError, match="ORA-00001"):
                _execute(conn, build, {**retry, "req": "request"})
            _execute(conn, build, retry)
            _execute(
                conn,
                """UPDATE rag_kb_graph_builds SET state='FAILED',
                finished_at=SYSTIMESTAMP WHERE knowledge_base_id=:kb AND build_id=:job""",
                retry,
            )
            row = _fetch_one(
                conn,
                "SELECT build_id FROM rag_kb_graph_heads WHERE knowledge_base_id=:kb",
                candidate,
            )
            assert row is not None and row["build_id"] == a
            next_build = {**retry, "job": "second", "req": "third"}
            _execute(conn, build, next_build)
            _execute(
                conn,
                """UPDATE rag_kb_graph_builds SET state='PUBLISHED',
                finished_at=SYSTIMESTAMP WHERE knowledge_base_id=:kb AND build_id=:job""",
                next_build,
            )
            for expected, active, generation in [(0, a, 1), (1, "second", 2)]:
                _execute(
                    conn,
                    """UPDATE rag_kb_graph_heads SET build_id=:job,
                    generation=generation+1 WHERE knowledge_base_id=:kb AND generation=:expected""",
                    {**next_build, "expected": expected},
                )
                head = _fetch_one(
                    conn,
                    """SELECT build_id,generation FROM rag_kb_graph_heads
                    WHERE knowledge_base_id=:kb""",
                    next_build,
                )
                assert head == {"build_id": active, "generation": generation}
        finally:
            conn.rollback()

    await OracleClient()._run_transaction(check)
