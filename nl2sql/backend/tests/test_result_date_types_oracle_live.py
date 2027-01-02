"""実 Oracle で、日付・日時の列の型と値（時差を含む）が結果に残るか（D-7694）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、表を作らずに DUAL を
読む。LLM は呼ばない。
"""

from __future__ import annotations

import os

import pytest

from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.security.request_actor import actor_scope

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

_SQL = """
SELECT DATE '2026-11-05' AS D,
       TIMESTAMP '2026-11-05 13:45:00' AS TS,
       TIMESTAMP '2026-11-05 13:45:00 +09:00' AS TZ,
       TIMESTAMP '2026-11-05 13:45:00.12 -05:30' AS TZ_FRACTION,
       FROM_TZ(TIMESTAMP '2026-11-05 13:45:00', 'Asia/Tokyo') AS TZ_REGION,
       CAST(TIMESTAMP '2026-11-05 13:45:00' AS TIMESTAMP WITH LOCAL TIME ZONE) AS LTZ,
       CAST(NULL AS TIMESTAMP WITH TIME ZONE) AS TZ_NULL,
       '2026-11-05' AS TEXT
  FROM DUAL
"""
_TYPES = {
    "D": "DATE",
    "TS": "TIMESTAMP",
    "TZ": "TIMESTAMP WITH TIME ZONE",
    "TZ_FRACTION": "TIMESTAMP WITH TIME ZONE",
    "TZ_REGION": "TIMESTAMP WITH TIME ZONE",
    "LTZ": "TIMESTAMP WITH LOCAL TIME ZONE",
    "TZ_NULL": "TIMESTAMP WITH TIME ZONE",
    "TEXT": "",
}
_ROW = {
    "D": "2026-11-05T00:00:00",
    "TS": "2026-11-05T13:45:00",
    "TZ": "2026-11-05T13:45:00+09:00",
    "TZ_FRACTION": "2026-11-05T13:45:00.120000-05:30",
    "TZ_REGION": "2026-11-05T13:45:00+09:00",
    "LTZ": "2026-11-05T13:45:00",
    "TZ_NULL": None,
    "TEXT": "2026-11-05",
}


@pytest.mark.parametrize("admin_control_plane", [False, True], ids=["pool", "single"])
def test_date_columns_keep_type_and_offset(
    live_catalog_adapter: OracleNl2SqlAdapter, admin_control_plane: bool
) -> None:
    with actor_scope("reader", is_system_admin=True):
        results = live_catalog_adapter.execute_select(
            _SQL, 10, admin_control_plane=admin_control_plane
        )
    assert {column.name: column.data_type for column in results.column_metadata} == _TYPES
    assert results.rows == [_ROW]


def test_db_admin_script_keeps_type_and_offset(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    [result] = live_catalog_adapter.execute_admin_script(
        [_SQL], query_indexes=frozenset({1}), max_rows=10
    )
    results = result["select_result"]
    assert {column.name: column.data_type for column in results.column_metadata} == _TYPES
    assert results.rows == [_ROW]
