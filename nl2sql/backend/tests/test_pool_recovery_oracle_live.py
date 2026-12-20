"""共有プールの待機上限、例外時のロールバックと再貸出を実 DB で確認する。"""

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest.mock import Mock
from uuid import uuid4

import oracledb
import pytest
from pr_backend_core.oracle_pool import OraclePoolSize, SharedOraclePool

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="隔離 Oracle 用"
)


def test_exhaustion_rollback_and_next_borrow() -> None:
    options = {k: os.environ["PLATFORM_ORACLE_" + k.upper()] for k in ("user", "password", "dsn")}
    pool = SharedOraclePool(name="synthetic", size=OraclePoolSize(1, 1), wait_timeout_ms=500)
    name = "Q" + uuid4().hex[:16].upper()

    def competing_request() -> None:
        with pool.connection(options):
            pytest.fail("使用中の接続が貸し出されました")

    with oracledb.connect(**options) as audit, audit.cursor() as observer:
        observer.execute(f"CREATE TABLE {name} (K NUMBER PRIMARY KEY)")
        try:
            with (
                pytest.raises(RuntimeError, match="合成中断"),
                pool.connection(options) as session,
                session.cursor() as cursor,
            ):
                cursor.execute("SELECT SYS_CONTEXT('USERENV','SESSIONID') FROM dual")
                identity = cursor.fetchone()
                cursor.execute(f"INSERT INTO {name} VALUES (1)")
                with (
                    ThreadPoolExecutor(max_workers=1) as workers,
                    pytest.raises(oracledb.Error, match="DPY-4005|ORA-24459"),
                ):
                    workers.submit(competing_request).result(timeout=8)
                cursor.execute(f"SELECT K FROM {name}")
                assert cursor.fetchall() == [(1,)]
                raise RuntimeError("合成中断")
            with pool.connection(options) as reused, reused.cursor() as cursor:
                cursor.execute("SELECT SYS_CONTEXT('USERENV','SESSIONID') FROM dual")
                assert cursor.fetchone() == identity
                cursor.execute(f"SELECT K FROM {name}")
                assert cursor.fetchall() == []
                cursor.execute(f"INSERT INTO {name} VALUES (2)")
                reused.commit()
            observer.execute(f"SELECT K FROM {name}")
            assert observer.fetchall() == [(2,)]
        finally:
            pool.close()
            observer.execute(f"DROP TABLE {name} PURGE")


def test_retry_partial_migration(
    live_catalog_adapter: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.features.settings.system_schema import MigrationArtifact, system_schema_manager

    # 共有台帳への記録だけを差し替え、DDL と再実行は実 DB で行う。
    recorded = Mock()
    monkeypatch.setattr(system_schema_manager, "_merge_migration", recorded)
    table = "M" + uuid4().hex[:16].upper()
    file = tmp_path / "sample.sql"
    file.write_text(
        f"CREATE TABLE {table} (K NUMBER PRIMARY KEY);\nCREATE INDEX {table}_I ON {table} (V);\n",
        encoding="utf-8",
    )
    migration = MigrationArtifact(1, str(file.resolve()), "合成")
    with live_catalog_adapter.connection() as conn, conn.cursor() as cursor:
        try:
            with pytest.raises(oracledb.Error, match="ORA-00904"):
                system_schema_manager._apply_migration(conn, migration)
            recorded.assert_not_called()
            cursor.execute(f"INSERT INTO {table} VALUES (42)")
            cursor.execute(f"ALTER TABLE {table} ADD V NUMBER")
            system_schema_manager._apply_migration(conn, migration)
            recorded.assert_called_once()
            cursor.execute(f"SELECT K FROM {table}")
            assert cursor.fetchall() == [(42,)]
            cursor.execute("SELECT status FROM user_indexes WHERE index_name=:1", [table + "_I"])
            assert cursor.fetchall() == [("VALID",)]
        finally:
            cursor.execute(f"DROP TABLE {table} PURGE")
