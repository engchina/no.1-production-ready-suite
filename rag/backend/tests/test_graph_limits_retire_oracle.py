"""Graph の 1 日の回数と文字数の上限を消す migration のテスト（#7043）。

実 Oracle で、旧版の設定と予約の表に戻した DB へ migration を 2 回当て、設定を今の形で読めること、
表が消えること、構築の表から同時実行数を数えられることを確かめる（未到達なら oracle_db fixture が
skip する）。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest

from app.clients import graph_limits
from app.clients.graph_limit_schema import (
    RETIRED_GRAPH_RESERVATION_SCHEMA,
    removed_graph_limits_sql,
)
from app.clients.oracle import _json_loads
from app.rag.oracle_schema import split_sql_statements
from app.schemas.graph_limits import GraphPolicy
from tests import _oracle_test_db

_TABLE = "RAG_GLOBAL_GRAPH_RESERVATIONS"
_POLICY = {
    "generation_model": "synthetic",
    "generation_region": "us-chicago-1",
    "max_concurrent": 2,
    "max_documents": 5,
    "reasoning_effort": "none",
    "timeout_seconds": 60,
}


def _table_count(cursor: Any) -> int:
    cursor.execute("SELECT COUNT(*) FROM user_tables WHERE table_name = :name", {"name": _TABLE})
    return int(cursor.fetchone()[0])


@pytest.fixture
def legacy(oracle_schema_locked: None) -> Iterator[tuple[Any, Any]]:
    """旧版の設定と予約の表を作り、後で必ず片付ける。"""
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute(
            """SELECT revision, JSON_SERIALIZE(policy_json RETURNING CLOB), updated_by
            FROM rag_global_graph_policy"""
        )
        saved = [(r[0], json.dumps(_json_loads(r[1])), r[2]) for r in cursor.fetchall()]
        insert = """INSERT INTO rag_global_graph_policy
            (policy_id, revision, policy_json, updated_by) VALUES (1, :1, JSON(:2), :3)"""
        try:
            for statement in split_sql_statements(RETIRED_GRAPH_RESERVATION_SCHEMA):
                cursor.execute(statement)
            cursor.execute(
                """INSERT INTO rag_global_graph_reservations (knowledge_base_id, build_id,
                operation, revision, document_count, input_characters)
                VALUES ('kb', 'build', 'build', 1, 1, 1)"""
            )
            cursor.execute("DELETE FROM rag_global_graph_policy")
            limits = {"max_daily_runs": 1, "max_characters": 1, "max_daily_characters": 1}
            cursor.execute(insert, [4, json.dumps(_POLICY | limits), "synthetic"])
            connection.commit()
            yield connection, cursor
        finally:
            connection.rollback()
            if _table_count(cursor):
                cursor.execute(f"DROP TABLE {_TABLE} CASCADE CONSTRAINTS PURGE")
            cursor.execute("DELETE FROM rag_global_graph_policy")
            for row in saved:
                cursor.execute(insert, list(row))
            connection.commit()


def test_retire_graph_limits_migration_on_real_oracle(legacy: tuple[Any, Any]) -> None:
    _, cursor = legacy
    for _ in range(2):  # 2 回目は何もしない（冪等）。
        for statement in split_sql_statements(removed_graph_limits_sql()):
            cursor.execute(statement)
        assert _table_count(cursor) == 0
        cursor.execute("SELECT revision, JSON_SERIALIZE(policy_json) FROM rag_global_graph_policy")
        revision, saved = cursor.fetchone()
        assert revision == 5
        assert GraphPolicy.model_validate(_json_loads(saved)).model_dump(mode="json") == _POLICY


def test_concurrency_is_counted_from_builds(oracle_schema_locked: None) -> None:
    kb_id = f"pytest-kb-{uuid4().hex}"
    build_id = uuid4().hex
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute(
            """SELECT COUNT(*) FROM rag_kb_graph_builds
            WHERE state IN ('QUEUED','RUNNING','CANCELLING')"""
        )
        config = GraphPolicy.model_validate(
            _POLICY | {"max_concurrent": int(cursor.fetchone()[0]) + 1}
        )
        try:
            cursor.execute(
                "INSERT INTO rag_knowledge_bases (knowledge_base_id, name) VALUES (:id, :id)",
                {"id": kb_id},
            )
            cursor.execute(
                """INSERT INTO rag_kb_graph_configs
                (knowledge_base_id, revision, config_digest, config_json, actor_uuid)
                VALUES (:kb, 1, :digest, JSON('{}'), 'actor')""",
                {"kb": kb_id, "digest": "a" * 64},
            )
            assert graph_limits.blocked(connection, config, 1, 1) is None
            cursor.execute(
                """INSERT INTO rag_kb_graph_builds (knowledge_base_id, build_id, actor_uuid,
                request_key, config_revision, expected_generation, manifest_digest, state)
                VALUES (:kb, :build, 'actor', 'key', 1, 0, :digest, 'QUEUED')""",
                {"kb": kb_id, "build": build_id, "digest": "a" * 64},
            )
            assert graph_limits.blocked(connection, config, 1, 1) == "CONCURRENCY_LIMIT"
            assert graph_limits.blocked(connection, config, 1, 1, build_id=build_id) is None
            cursor.execute(
                """UPDATE rag_kb_graph_builds SET state = 'FAILED', finished_at = SYSTIMESTAMP
                WHERE build_id = :build""",
                {"build": build_id},
            )
            assert graph_limits.blocked(connection, config, 1, 1) is None
        finally:
            connection.rollback()
