"""実 Oracle AI Database で、取り込んだ表に元の見出しがコメントで残ること（#7689）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、一意な名前の表を作り、
finally で必ず消す。
"""

from __future__ import annotations

import os
import uuid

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
