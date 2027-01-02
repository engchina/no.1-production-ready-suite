"""実 Oracle で、日付・日時の列の型と値（時差を含む）が結果に残るか（D-7694）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、表を作らずに DUAL を
読む。LLM は呼ばない。
"""

from __future__ import annotations

import os

import pytest

from app.features.nl2sql.models import QueryResults
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.security.request_actor import actor_scope

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

_AT = "TIMESTAMP '2026-11-05 13:45:00"
_ZONED = "TIMESTAMP WITH TIME ZONE"
# 列の式・型・値。1 列ずつ流し、読めない型を見分けられるようにする。
_COLUMNS = {
    "DATE": ("DATE '2026-11-05'", "DATE", "2026-11-05T00:00:00"),
    "TIMESTAMP": (f"{_AT}'", "TIMESTAMP", "2026-11-05T13:45:00"),
    "OFFSET": (f"{_AT} +09:00'", _ZONED, "2026-11-05T13:45:00+09:00"),
    "FRACTION": (f"{_AT}.12 -05:30'", _ZONED, "2026-11-05T13:45:00.120000-05:30"),
    "REGION": (f"FROM_TZ({_AT}', 'Asia/Tokyo')", _ZONED, "2026-11-05T13:45:00+09:00"),
    "SUMMER": (
        "FROM_TZ(TIMESTAMP '2026-07-01 12:00:00', 'America/New_York')",
        _ZONED,
        "2026-07-01T12:00:00-04:00",
    ),
    "ZONED_NULL": ("CAST(NULL AS TIMESTAMP WITH TIME ZONE)", _ZONED, None),
    "TEXT": ("'2026-11-05'", "", "2026-11-05"),
}


def _select(names: list[str]) -> str:
    return (
        "SELECT " + ", ".join(f"{_COLUMNS[name][0]} AS {name}_C" for name in names) + " FROM DUAL"
    )


def _check(results: QueryResults, names: list[str]) -> None:
    assert {column.name: column.data_type for column in results.column_metadata} == {
        f"{name}_C": _COLUMNS[name][1] for name in names
    }
    assert results.rows == [{f"{name}_C": _COLUMNS[name][2] for name in names}]


@pytest.mark.parametrize("name", list(_COLUMNS))
def test_each_date_column_keeps_type_and_offset(
    live_catalog_adapter: OracleNl2SqlAdapter, name: str
) -> None:
    with actor_scope("reader", is_system_admin=True):
        _check(live_catalog_adapter.execute_select(_select([name]), 10), [name])


@pytest.mark.parametrize("admin_control_plane", [False, True], ids=["pool", "single"])
def test_date_columns_keep_type_and_offset_together(
    live_catalog_adapter: OracleNl2SqlAdapter, admin_control_plane: bool
) -> None:
    names = list(_COLUMNS)
    with actor_scope("reader", is_system_admin=True):
        results = live_catalog_adapter.execute_select(
            _select(names), 10, admin_control_plane=admin_control_plane
        )
    _check(results, names)


def test_db_admin_script_keeps_type_and_offset(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    names = list(_COLUMNS)
    [result] = live_catalog_adapter.execute_admin_script(
        [_select(names)], query_indexes=frozenset({1}), max_rows=10
    )
    assert result["status"] == "success", result.get("error_message")
    _check(result["select_result"], names)


def test_written_query_shape_and_order_are_kept(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    """重名・名前の無い式・WITH・並べ替え・末尾の注釈があっても、列と行の順を変えない。"""
    sql = f"""
WITH Q AS (
  SELECT LEVEL AS N, {_COLUMNS["REGION"][0]} + NUMTODSINTERVAL(LEVEL, 'DAY') AS Z
    FROM DUAL CONNECT BY LEVEL <= 30
)
SELECT N, Z, Z, 'a' || 'b' FROM Q ORDER BY N DESC -- 注釈"""
    with actor_scope("reader", is_system_admin=True):
        results = live_catalog_adapter.execute_select(sql, 30)
    assert results.columns[:3] == ["N", "Z", "Z_2"]
    assert [row["N"] for row in results.rows] == list(range(30, 0, -1))
    assert results.rows[-1]["Z"] == results.rows[-1]["Z_2"] == "2026-11-06T13:45:00+09:00"
