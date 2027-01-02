"""実 Oracle AI Database で、取り込んだ表に元の見出し（#7689）と元の値（#7949）が残ること。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、一意な名前の表を作り、
finally で必ず消す。
"""

from __future__ import annotations

import os
import uuid
from decimal import Decimal

import pytest

from app.features.nl2sql.models import CsvImportColumn
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)


def test_original_headers_become_comments_and_match_the_next_upload(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    adapter = live_catalog_adapter
    table = "T7689_" + uuid.uuid4().hex[:10].upper()

    def column(source: str, name: str) -> CsvImportColumn:
        return CsvImportColumn(source_name=source, column_name=name, data_type="VARCHAR2(40 CHAR)")

    try:
        adapter.import_tabular_table(
            table_name=table,
            columns=[column("担当's 部署", "DEPARTMENT"), column("CODE", "CODE")],
            rows=[{"DEPARTMENT": "窓口", "CODE": "1"}],
            mode="create",
        )
        # 同じ見出しのファイルは、自動の列名のままでも、直した列名の表に追記できる。
        result = adapter.upload_csv_to_existing_table(
            table_name=table,
            columns=[column("担当's 部署", "S"), column("CODE", "CODE")],
            rows=[{"S": "受付", "CODE": "2"}],
            truncate=False,
        )
        assert result["success_count"] == 1, result
        with adapter.connection() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT column_name, comments FROM user_col_comments "
                "WHERE table_name = :name ORDER BY column_name",
                {"name": table},
            )
            assert cursor.fetchall() == [("CODE", None), ("DEPARTMENT", "担当's 部署")]
            cursor.execute(f'SELECT department, code FROM "{table}" ORDER BY code')  # nosec B608
            assert cursor.fetchall() == [("窓口", "1"), ("受付", "2")]
    finally:
        with adapter.connection() as connection, connection.cursor() as cursor:
            cursor.execute(f'DROP TABLE "{table}" PURGE')


def test_imported_values_keep_every_digit_and_fraction(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    """38 桁の数値と小数の秒 6 桁が、新しい表・既存の表・行の追加の 3 経路で変わらない（#7949）。"""
    adapter = live_catalog_adapter
    table = "T7949_" + uuid.uuid4().hex[:10].upper()
    columns = [
        CsvImportColumn(source_name=name, column_name=name, data_type=data_type)
        for name, data_type in (("N", "NUMBER"), ("D", "DATE"), ("T", "TIMESTAMP"))
    ]
    numbers = [
        "0.12345678901234567890123456789012345678",
        "12345678901234567890123456789012345678",
        "-12345678901234.567891",
        "0.00000001",
    ]
    rows: list[dict[str, str | None]] = [
        {"N": number, "D": "2027-01-31", "T": "2027-01-31 23:59:59.123456"} for number in numbers
    ]
    try:
        adapter.import_tabular_table(table_name=table, columns=columns, rows=rows, mode="create")
        adapter.import_tabular_table(table_name=table, columns=columns, rows=rows, mode="append")
        result = adapter.upload_csv_to_existing_table(
            table_name=table, columns=columns, rows=rows, truncate=False
        )
        assert result["success_count"] == len(rows), result
        # 月/日と決まる列、秒の無い日時、日/月と月/日のどちらとも読める日付。
        result = adapter.upload_csv_to_existing_table(
            table_name=table,
            columns=columns,
            rows=[
                {"N": "1", "D": "01/05/2027", "T": "2027-01-05 10:00"},
                {"N": "2", "D": "01/31/2027", "T": "01/05/2027"},
            ],
            truncate=False,
        )
        assert (result["success_count"], result["error_count"]) == (1, 1), result
        assert "T: 日/月と月/日" in result["row_errors"][0]
        with adapter.connection() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT TO_CHAR(n, 'TM9'), TO_CHAR(d, 'YYYY-MM-DD HH24:MI:SS'), "  # nosec B608
                f"TO_CHAR(t, 'YYYY-MM-DD HH24:MI:SS.FF6') FROM \"{table}\""
            )
            stored = sorted((Decimal(number), day, moment) for number, day, moment in cursor)
        saved = ("2027-01-31 00:00:00", "2027-01-31 23:59:59.123456")
        assert stored == sorted(
            [(Decimal(number), *saved) for number in numbers] * 3
            + [(Decimal(1), "2027-01-05 00:00:00", "2027-01-05 10:00:00.000000")]
        )
    finally:
        with adapter.connection() as connection, connection.cursor() as cursor:
            cursor.execute(f'DROP TABLE IF EXISTS "{table}" PURGE')
