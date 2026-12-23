"""原文の推薦の確認と利用枠は、Select AI とは別に管理する。"""

from contextlib import closing
from math import inf
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.clients import graph_call_quota as call_quota
from app.clients import graph_recommend_quota as quota
from app.clients.oracle import OracleClient, _execute, _fetch_one
from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from app.rag.system_schema import MANAGED_TABLES

_TABLE = "rag_global_graph_rec_calls"


def _migration() -> str:
    section = next(
        s for s in oracle_schema_migration_sections() if s.name == "20261217_6846_graph_rec_calls"
    )
    assert section.data_step is None and not section.destructive_note
    (statement,) = split_sql_statements(section.sql)
    return statement


def test_quota_migration_is_independent() -> None:
    assert _TABLE.upper() in MANAGED_TABLES
    statement = _migration()
    assert f"FROM user_tables WHERE table_name = '{_TABLE.upper()}'" in statement
    assert "token_hash VARCHAR2(64) PRIMARY KEY" in statement
    assert "rag_global_graph_plan_calls" not in statement.lower()


@pytest.mark.parametrize("token", ["", "a" * 63, "a" * 65, "x" * 64, "a" * 64 + "\n"])
def test_invalid_hash_never_reaches_database(token: str) -> None:
    conn, validate = Mock(), Mock()
    assert not quota.reserve_recommend_call(conn, 1, inf, token_hash=token, validate=validate)
    conn.cursor.assert_not_called()
    validate.assert_not_called()


def test_reservation_binds_token_and_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = Mock()
    monkeypatch.setattr(call_quota, "_execute", conn.sql)
    monkeypatch.setattr(call_quota, "_insert", conn.insert)
    conn.insert.return_value = None
    token = "a" * 64
    assert not quota.reserve_recommend_call(conn, 0, inf, token_hash=token, validate=conn.check)
    assert not conn.mock_calls
    assert not quota.reserve_recommend_call(conn, 1, inf, token_hash=token, validate=conn.check)
    assert f"LOCK TABLE {_TABLE} IN EXCLUSIVE MODE" in conn.sql.call_args_list[0].args[1]
    assert conn.insert.call_args.args[2] == {"token_hash": token, "max_calls": 1}
    conn.check.assert_not_called()
    conn.commit.assert_not_called()


@pytest.mark.usefixtures("oracle_db")
def test_recommend_quota_oracle(monkeypatch: pytest.MonkeyPatch) -> None:
    """テスト専用表で再移行、同じ確認の再利用、上限と期限切れの扱いを検証する。"""
    table = "rag_t" + uuid4().hex[:16]
    statement = _migration().replace(_TABLE, table).replace(_TABLE.upper(), table.upper())
    for name in ("_execute", "_execute_count", "_insert"):
        run = getattr(call_quota, name)
        monkeypatch.setattr(
            call_quota,
            name,
            lambda c, sql, binds, run=run: run(c, sql.replace(_TABLE, table), binds),
        )
    with closing(OracleClient().open_dedicated_connection()) as conn:

        def take(token: str) -> bool:
            return quota.reserve_recommend_call(
                conn, 2, inf, token_hash=token * 64, validate=lambda: True
            )

        _execute(conn, statement, {})
        try:
            assert take("a")
            _execute(conn, statement, {})
            assert not take("a")
            assert take("b")
            assert not take("c")
            _execute(
                conn,
                f"UPDATE {table} SET reserved_at=SYSTIMESTAMP-INTERVAL '2' HOUR "
                "WHERE token_hash=:h",
                {"h": "a" * 64},
            )
            conn.commit()
            assert take("c")
            assert not take("b")
            assert (
                _fetch_one(
                    conn, f"SELECT token_hash FROM {table} WHERE token_hash=:h", {"h": "a" * 64}
                )
                is None
            )
        finally:
            conn.rollback()
            _execute(conn, f"DROP TABLE {table} PURGE", {})
