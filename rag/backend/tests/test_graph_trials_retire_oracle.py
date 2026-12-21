"""Graph の試行の表を消す migration のテスト（#6998）。

SQL の形は ``test_oracle_schema_cli.py`` が確かめる。ここでは実 Oracle で、旧版の表に戻した DB へ
migration を当て、未回収の試行が残る間は何も消えないこと、回収後は表と専用の権限だけが消えること、
冪等なことを確かめる（未到達なら oracle_db fixture が skip する）。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest

from app.clients.graph_trial_schema import GRAPH_TRIAL_SCHEMA
from app.rag.oracle_schema import (
    RETIRED_GRAPH_TRIAL_TABLES,
    retire_graph_trials_sql,
    split_sql_statements,
)
from tests import _oracle_test_db


def _apply_migration(cursor: Any) -> None:
    for statement in split_sql_statements(retire_graph_trials_sql()):
        cursor.execute(statement)


def _tables(cursor: Any) -> set[str]:
    cursor.execute("SELECT table_name FROM user_tables WHERE table_name LIKE 'RAG_KB_GRAPH_TRIAL%'")
    return {str(row[0]) for row in cursor.fetchall()}


def _permissions(cursor: Any, role_id: str) -> set[str]:
    cursor.execute(
        "SELECT permission_code FROM rag_role_permissions WHERE role_id = :id", {"id": role_id}
    )
    return {str(row[0]) for row in cursor.fetchall()}


@pytest.fixture
def legacy_trial_schema(oracle_schema_locked: None) -> Iterator[tuple[Any, Any, str, str]]:
    """旧版の試行の表・権限の付与を作り、後で必ず片付ける。"""
    kb_id = f"pytest-kb-{uuid4().hex}"
    role_id = str(uuid4())
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        try:
            for statement in split_sql_statements(GRAPH_TRIAL_SCHEMA):
                cursor.execute(statement)
            cursor.execute(
                "INSERT INTO rag_knowledge_bases (knowledge_base_id, name) VALUES (:id, :id)",
                {"id": kb_id},
            )
            cursor.execute(
                "INSERT INTO platform_roles (role_id, role_code, display_name) "
                "VALUES (:id, :id, :id)",
                {"id": role_id},
            )
            cursor.executemany(
                "INSERT INTO rag_role_permissions (role_id, permission_code) VALUES (:1, :2)",
                [
                    (role_id, code)
                    for code in ("rag.graph.edit", "rag.graph.suggest", "rag.graph.preview")
                ],
            )
            connection.commit()
            yield connection, cursor, kb_id, role_id
        finally:
            connection.rollback()
            for table in _tables(cursor):
                cursor.execute(f"DROP TABLE {table} CASCADE CONSTRAINTS PURGE")
            cursor.execute("DELETE FROM platform_roles WHERE role_id = :id", {"id": role_id})
            cursor.execute(
                "DELETE FROM rag_knowledge_bases WHERE knowledge_base_id = :id", {"id": kb_id}
            )
            connection.commit()


def test_retire_graph_trials_migration_on_real_oracle(
    legacy_trial_schema: tuple[Any, Any, str, str],
) -> None:
    connection, cursor, kb_id, role_id = legacy_trial_schema
    oracledb = pytest.importorskip("oracledb")
    cursor.execute(
        """INSERT INTO rag_kb_graph_trials
        (knowledge_base_id, build_id, actor_uuid, request_key, operation, usage_json, state,
         lease_token, lease_until)
        VALUES (:kb, 'trial', 'actor', 'key', 'previews', JSON('{}'), 'RUNNING',
                'lease', SYSTIMESTAMP + INTERVAL '1' HOUR)""",
        {"kb": kb_id},
    )
    connection.commit()

    def assert_blocked() -> None:
        with pytest.raises(oracledb.DatabaseError, match="ORA-20001"):
            _apply_migration(cursor)
        assert _tables(cursor) == set(RETIRED_GRAPH_TRIAL_TABLES)
        assert "rag.graph.preview" in _permissions(cursor, role_id)

    assert_blocked()  # 実行中
    cursor.execute(
        """UPDATE rag_kb_graph_trials SET state = 'FAILED', graph_name = :name,
        finished_at = SYSTIMESTAMP, lease_token = NULL, lease_until = NULL
        WHERE knowledge_base_id = :kb""",
        {"kb": kb_id, "name": f"RAG_G_{uuid4().hex}"},
    )
    connection.commit()
    assert_blocked()  # 終わったが、抽出用オブジェクトを回収していない
    cursor.execute(
        """INSERT INTO rag_kb_graph_trial_events
        (knowledge_base_id, build_id, event_no, actor_uuid, step_code)
        VALUES (:kb, 'trial', 1, 'actor', 'CANDIDATE_RECLAIMED')""",
        {"kb": kb_id},
    )
    connection.commit()

    for _ in range(2):  # 2 回目は何もしない（冪等）。
        _apply_migration(cursor)
        assert _tables(cursor) == set()
        assert _permissions(cursor, role_id) == {"rag.graph.edit"}
