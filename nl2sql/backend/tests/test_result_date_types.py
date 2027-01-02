"""結果の列の、日付・日時の型と値の取り方（D-7694）。"""

from __future__ import annotations

from typing import Any

import oracledb
import pytest

from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.oracle_lob import execute_query_keeping_time_zone, time_zone_as_iso_sql
from app.features.nl2sql.synthetic_preview import SyntheticPreview, _date_column_type


def test_query_columns_carry_the_date_types_of_the_driver() -> None:
    types = [
        oracledb.DB_TYPE_DATE,
        oracledb.DB_TYPE_TIMESTAMP,
        oracledb.DB_TYPE_TIMESTAMP_TZ,
        oracledb.DB_TYPE_TIMESTAMP_LTZ,
        oracledb.DB_TYPE_VARCHAR,
    ]
    description = [(f"C{index}", kind) for index, kind in enumerate(types)]
    metadata = OracleNl2SqlAdapter._query_column_metadata(description, [f"C{i}" for i in range(5)])
    assert [column.data_type for column in metadata] == [
        "DATE",
        "TIMESTAMP",
        "TIMESTAMP WITH TIME ZONE",
        "TIMESTAMP WITH LOCAL TIME ZONE",
        "",
    ]


class _Cursor:
    """列の型を返し、実行した SQL を記録する cursor。`errors` は文の先頭の語ごとの失敗。"""

    def __init__(self, *types: Any, **errors: Exception) -> None:
        self.description = [("A", kind) for kind in types]
        self.errors = errors
        self.executed: list[tuple[Any, ...]] = []

    def execute(self, *args: Any) -> None:
        self.executed.append(args)
        if error := self.errors.get(str(args[0]).split()[0]):
            raise error


def _wrapped(sql: str) -> str:
    return (
        f"WITH PRS_RESULT (C0, C1) AS (\n{sql}\n) "
        f"SELECT {time_zone_as_iso_sql('C0')} AS C0, C1 FROM PRS_RESULT"
    )


_ZONED = (oracledb.DB_TYPE_TIMESTAMP_TZ, oracledb.DB_TYPE_NUMBER)


def test_query_without_time_zone_columns_runs_once_as_written() -> None:
    cursor = _Cursor(oracledb.DB_TYPE_DATE, oracledb.DB_TYPE_TIMESTAMP_LTZ)
    description = execute_query_keeping_time_zone(cursor, "SELECT A, A FROM T", {"v": "1"})
    assert cursor.executed == [("SELECT A, A FROM T", {"v": "1"})]
    assert description == cursor.description


@pytest.mark.parametrize("unreadable", [False, True], ids=["offset", "region"])
def test_time_zone_columns_are_turned_into_text_by_the_database(unreadable: bool) -> None:
    # 地域名の時間帯は driver が DPY-3022 で断るが、列の型は分かるので読み直す。
    error = oracledb.NotSupportedError("DPY-3022: named time zones are not supported")
    cursor = _Cursor(*_ZONED, **({"SELECT": error} if unreadable else {}))
    sql = "SELECT A, A FROM T WHERE B = :v -- 注釈"
    description = execute_query_keeping_time_zone(cursor, sql, {"v": "1"})
    assert cursor.executed == [(sql, {"v": "1"}), (_wrapped(sql), {"v": "1"})]
    # 返す型は、文字に変える前のもの。
    assert tuple(column[1] for column in description) == _ZONED


def test_query_that_cannot_be_nested_is_read_as_written() -> None:
    nested = oracledb.DatabaseError("ORA-00907: missing right parenthesis")
    sql = "SELECT A, B FROM T FOR UPDATE"
    cursor = _Cursor(*_ZONED, WITH=nested)
    execute_query_keeping_time_zone(cursor, sql)
    assert cursor.executed == [(sql,), (_wrapped(sql),), (sql,)]


def test_cancel_is_not_followed_by_another_run() -> None:
    cursor = _Cursor(*_ZONED, WITH=oracledb.OperationalError("ORA-01013: user requested cancel"))
    with pytest.raises(oracledb.OperationalError):
        execute_query_keeping_time_zone(cursor, "SELECT A, B FROM T")
    assert len(cursor.executed) == 2


def test_other_unsupported_types_are_reported() -> None:
    cursor = _Cursor(oracledb.DB_TYPE_NUMBER, SELECT=oracledb.NotSupportedError("DPY-3007"))
    with pytest.raises(oracledb.NotSupportedError):
        execute_query_keeping_time_zone(cursor, "SELECT A FROM T")
    assert len(cursor.executed) == 1


def test_synthetic_preview_reads_text_but_applies_the_original_value() -> None:
    stage: dict[str, Any] = {
        "name": "APP.STAGE",
        "seeds": [],
        "metadata": {"columns": [("D", "DATE"), ("Z", "TIMESTAMP(6) WITH TIME ZONE")]},
    }
    shown, _ = SyntheticPreview.select_sql(stage, time_zone_as_text=True)
    applied, _ = SyntheticPreview.select_sql(stage)
    zoned = time_zone_as_iso_sql('"Z"')
    assert shown.startswith(f'SELECT "D",{zoned} FROM ')
    assert applied.startswith('SELECT "D","Z" FROM ')


@pytest.mark.parametrize(
    ("data_type", "expected"),
    [
        ("DATE", "DATE"),
        ("TIMESTAMP(6)", "TIMESTAMP"),
        ("TIMESTAMP(3) WITH LOCAL TIME ZONE", "TIMESTAMP WITH LOCAL TIME ZONE"),
        ("VARCHAR2", ""),
    ],
)
def test_catalog_types_are_mapped_to_the_same_names(data_type: str, expected: str) -> None:
    assert _date_column_type(data_type) == expected
