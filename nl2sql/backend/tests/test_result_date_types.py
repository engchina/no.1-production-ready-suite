"""結果の列の、日付・日時の型と値の取り方（D-7694）。"""

from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace
from typing import Any

import oracledb
import pytest

from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.oracle_lob import configure_time_zone_fetch_as_iso
from app.features.nl2sql.synthetic_preview import _date_column_type


def test_query_columns_carry_the_date_types_of_the_driver() -> None:
    types = [
        oracledb.DB_TYPE_DATE,
        oracledb.DB_TYPE_TIMESTAMP,
        oracledb.DB_TYPE_TIMESTAMP_TZ,
        oracledb.DB_TYPE_TIMESTAMP_LTZ,
        oracledb.DB_TYPE_VARCHAR,
    ]
    cursor = SimpleNamespace(description=[(f"C{index}", kind) for index, kind in enumerate(types)])
    metadata = OracleNl2SqlAdapter._query_column_metadata(cursor, [f"C{i}" for i in range(5)])
    assert [column.data_type for column in metadata] == [
        "DATE",
        "TIMESTAMP",
        "TIMESTAMP WITH TIME ZONE",
        "TIMESTAMP WITH LOCAL TIME ZONE",
        "",
    ]


def test_only_time_zone_columns_are_fetched_as_iso_text() -> None:
    calls: list[dict[str, Any]] = []

    class Cursor:
        arraysize = 100
        outputtypehandler: Any = None

        def var(self, kind: Any, **kwargs: Any) -> str:
            calls.append({"kind": kind, **kwargs})
            return "var"

    cursor = Cursor()
    configure_time_zone_fetch_as_iso(cursor)
    handler = cursor.outputtypehandler
    for kind in (oracledb.DB_TYPE_DATE, oracledb.DB_TYPE_TIMESTAMP, oracledb.DB_TYPE_CLOB):
        assert handler(cursor, SimpleNamespace(type_code=kind)) is None
    zoned = SimpleNamespace(type_code=oracledb.DB_TYPE_TIMESTAMP_TZ)
    assert handler(cursor, zoned) == "var"
    [call] = calls
    assert (call["kind"], call["arraysize"]) == (oracledb.DB_TYPE_VARCHAR, 100)
    convert = call["outconverter"]
    # `datetime.isoformat()` と同じ形（小数秒は値があるときだけ）。
    assert convert("2026-11-05T13:45:00.000000+09:00") == "2026-11-05T13:45:00+09:00"
    fraction = "2026-11-05T13:45:00.120000-05:30"
    assert convert(fraction) == fraction == datetime.fromisoformat(fraction).isoformat()
    assert convert(None) is None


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
