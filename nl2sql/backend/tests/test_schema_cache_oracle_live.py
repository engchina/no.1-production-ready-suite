"""実 DB の列変更と権限変更を、更新前の情報を保持するサービスでも確かめる。"""

import os
from uuid import uuid4

import pytest
from test_nl2sql_incremental_state import _apply_incremental_catalog, _incremental_service

from app.features.nl2sql.incremental_store import MemoryIncrementalNl2SqlRepository
from app.features.nl2sql.oracle_adapter import (
    OracleAdapterError,
    OracleNl2SqlAdapter,
    close_runtime_connection_pool,
)
from app.security.request_actor import actor_scope

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1" or not os.getenv("BOUNDARY_READER_PASSWORD"),
    reason="専用の読取利用者と実 Oracle が必要です",
)


def test_permission_and_schema_changes_after_cache_warmup(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    adapter = live_catalog_adapter
    reader = OracleNl2SqlAdapter(
        adapter.settings.model_copy(
            update={
                "oracle_user": "P4_READER",
                "oracle_password": os.environ["BOUNDARY_READER_PASSWORD"],
            }
        )
    )
    # 全体のカタログには書き込まない。実 DB の辞書を読み、検査専用の増分ストアを更新する。
    store = MemoryIncrementalNl2SqlRepository(seed_default=False)
    service = _incremental_service(store)
    name = "Q" + uuid4().hex[:16].upper()
    with adapter.connection() as owner, owner.cursor() as cur, actor_scope("reader"):
        cur.execute("SELECT USER FROM DUAL")
        schema = str(cur.fetchone()[0])
        quoted = schema.replace('"', '""')
        source = f'"{quoted}".{name}'
        key = (schema, name)
        cur.execute(f"CREATE TABLE {name} (K NUMBER)")
        try:
            cur.execute(f"INSERT INTO {name} VALUES (17)")
            owner.commit()
            cur.execute(f"GRANT SELECT ON {name} TO P4_READER")
            _apply_incremental_catalog(store, adapter.fetch_catalog_objects({key}))
            first = service.get_schema_object(*key)
            assert first and [col.column_name for col in first.table.columns] == ["K"]
            old_sql = f"SELECT K FROM {source}"
            assert reader.execute_select(old_sql, 1).rows == [{"K": 17}]
            cur.execute(f"REVOKE SELECT ON {name} FROM P4_READER")
            # キャッシュに列名が残ってもデータは参照できない。
            assert service.get_schema_object(*key) == first
            with pytest.raises(OracleAdapterError, match="ORA-00942"):
                reader.execute_select(old_sql, 1)

            cur.execute(f"ALTER TABLE {name} RENAME COLUMN K TO VAL")
            _apply_incremental_catalog(store, adapter.fetch_catalog_objects({key}))
            updated = service.get_schema_object(*key)
            assert updated and [col.column_name for col in updated.table.columns] == ["VAL"]
            assert updated.catalog_version != first.catalog_version
            new_sql = f"SELECT VAL FROM {source}"
            with pytest.raises(OracleAdapterError, match="ORA-00942"):
                reader.execute_select(new_sql, 1)
            cur.execute(f"GRANT SELECT ON {name} TO P4_READER")
            with pytest.raises(OracleAdapterError, match="ORA-00904"):
                reader.execute_select(old_sql, 1)
            assert reader.execute_select(new_sql, 1).rows == [{"VAL": 17}]
        finally:
            close_runtime_connection_pool()
            cur.execute(f"DROP TABLE {name} PURGE")
