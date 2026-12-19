"""実 Oracle で列変更、SQL エラー後の再利用と接続間の分離を確かめる。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import oracledb
import pytest

from app.features.nl2sql.oracle_adapter import (
    OracleAdapterError,
    OracleNl2SqlAdapter,
    close_runtime_connection_pool,
    close_state_connection_pool,
)
from app.security.request_actor import actor_scope

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)


@pytest.fixture
def adapter(live_catalog_adapter: OracleNl2SqlAdapter) -> Iterator[OracleNl2SqlAdapter]:
    # 上限を 1 にして、同じ接続を続けて借りた場合の状態を調べる。
    settings = live_catalog_adapter.settings.model_copy(
        update={"nl2sql_oracle_state_pool_max": 1, "nl2sql_oracle_runtime_pool_max": 1}
    )
    try:
        yield OracleNl2SqlAdapter(settings)
    finally:
        close_runtime_connection_pool()
        close_state_connection_pool()


@pytest.fixture
def table(adapter: OracleNl2SqlAdapter) -> Iterator[str]:
    # 識別子は検査内で作った英数字だけ。作成できた表だけを破棄する。
    name = "Q" + uuid4().hex[:16].upper()
    with adapter.connection() as conn, conn.cursor() as cur:
        cur.execute(f"CREATE TABLE {name} (K NUMBER PRIMARY KEY)")
        try:
            yield name
        finally:
            cur.execute(f"DROP TABLE {name} PURGE")


def _sid(conn: Any) -> str:
    with conn.cursor() as cur:
        cur.execute("SELECT SYS_CONTEXT('USERENV', 'SID') FROM DUAL")
        return str(cur.fetchone()[0])


def test_renamed_column_invalidates_sql_and_refreshes_catalog(
    adapter: OracleNl2SqlAdapter, table: str
) -> None:
    with adapter.connection() as conn, conn.cursor() as cur, actor_scope("reader"):
        cur.execute("SELECT USER FROM DUAL")
        keys = {(cur.fetchone()[0], table)}
        cur.execute(f"INSERT INTO {table} (K) VALUES (7)")
        conn.commit()
        before = adapter.fetch_catalog_objects(keys)
        assert [c.column_name for c in before.tables[0].columns] == ["K"]
        old = f"SELECT K FROM {table}"
        assert adapter.execute_select(old, 1).rows == [{"K": 7}]
        cur.execute(f"ALTER TABLE {table} RENAME COLUMN K TO K2")
        with pytest.raises(OracleAdapterError, match="ORA-00904"):
            adapter.execute_select(old, 1)
        after = adapter.fetch_catalog_objects(keys)
        assert [c.column_name for c in after.tables[0].columns] == ["K2"]
        assert before.schema_fingerprint != after.schema_fingerprint
        assert adapter.execute_select(f"SELECT K2 FROM {table}", 1).rows == [{"K2": 7}]


def test_state_pool_rolls_back_before_reuse(adapter: OracleNl2SqlAdapter, table: str) -> None:
    insert = f"INSERT INTO {table} (K) VALUES (:k)"
    read = f"SELECT K FROM {table} ORDER BY K"
    with adapter.state_connection() as conn, conn.cursor() as cur:
        sid = _sid(conn)
        cur.execute(insert, k=1)
        conn.commit()
        cur.execute(insert, k=2)
        with adapter.state_connection() as other, other.cursor() as observer:
            assert _sid(other) != sid
            observer.execute(read)
            assert observer.fetchall() == [(1,)]
    with (
        pytest.raises(oracledb.IntegrityError, match="ORA-00001"),
        adapter.state_connection() as conn,
        conn.cursor() as cur,
    ):
        assert _sid(conn) == sid
        cur.execute(read)
        assert cur.fetchall() == [(1,)]
        cur.execute(insert, k=3)
        cur.execute(insert, k=1)
    with adapter.state_connection() as conn, conn.cursor() as cur:
        assert _sid(conn) == sid
        cur.execute(read)
        assert cur.fetchall() == [(1,)]


def test_runtime_pool_separates_actors_and_restores_session_after_error(
    adapter: OracleNl2SqlAdapter,
) -> None:
    with adapter.state_connection() as state:
        state_sid = _sid(state)
    with actor_scope("admin", is_system_admin=True), adapter.runtime_connection() as admin:
        admin_sid = _sid(admin)
    with actor_scope("reader"):
        with adapter.runtime_connection(call_timeout_seconds=3) as conn:
            user_sid = _sid(conn)
            assert conn.call_timeout == 3000
        assert len({state_sid, admin_sid, user_sid}) == 3
        with pytest.raises(OracleAdapterError, match="ORA-01476"):
            adapter.execute_select("SELECT 1/0 FROM DUAL", 1)
        with adapter.runtime_connection() as conn, conn.cursor() as cur:
            assert _sid(conn) == user_sid
            assert conn.call_timeout == int(
                adapter.settings.nl2sql_oracle_call_timeout_seconds * 1000
            )
            cur.execute("SELECT SESSIONTIMEZONE FROM DUAL")
            assert cur.fetchone()[0] == "+00:00"
        assert adapter.execute_select("SELECT 1 AS K FROM DUAL", 1).rows == [{"K": 1}]


@pytest.mark.skipif(not os.getenv("BOUNDARY_READER_PASSWORD"), reason="専用の読取利用者が必要です")
def test_reader_loses_access_after_revoke_on_reused_connection(
    adapter: OracleNl2SqlAdapter, table: str
) -> None:
    # reader.sh の使い捨てユーザー。検査用の表以外には権限を与えない。
    reader = OracleNl2SqlAdapter(
        adapter.settings.model_copy(
            update={
                "oracle_user": "P4_READER",
                "oracle_password": os.environ["BOUNDARY_READER_PASSWORD"],
            }
        )
    )
    with adapter.connection() as owner, owner.cursor() as cur, actor_scope("reader"):
        cur.execute("SELECT USER FROM DUAL")
        schema = cur.fetchone()[0].replace('"', '""')
        sql = f'SELECT K FROM "{schema}".{table}'
        cur.execute(f"INSERT INTO {table} (K) VALUES (17)")
        owner.commit()
        with pytest.raises(OracleAdapterError, match="ORA-00942"):
            reader.execute_select(sql, 1)
        cur.execute(f"GRANT SELECT ON {table} TO P4_READER")
        try:
            assert reader.execute_select(sql, 1).rows == [{"K": 17}]
            with reader.runtime_connection() as conn:
                sid = _sid(conn)
        finally:
            cur.execute(f"REVOKE SELECT ON {table} FROM P4_READER")
        with pytest.raises(OracleAdapterError, match="ORA-00942"):
            reader.execute_select(sql, 1)
        with reader.runtime_connection() as conn:
            assert _sid(conn) == sid
