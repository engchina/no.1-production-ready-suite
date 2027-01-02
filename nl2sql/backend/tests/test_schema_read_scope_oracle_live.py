"""実 Oracle で、読める範囲に絞った DB 構造の一覧・件数・owner ごとの件数を確かめる。

`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ実行する。合成のカタログを同じ接続の中で読み、
最後にロールバックする。
"""

from __future__ import annotations

import os
import uuid
from contextlib import nullcontext

import pytest

from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import SchemaColumn, SchemaTable
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)


def test_structure_is_narrowed_to_the_allowed_objects(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    prefix = "Q" + uuid.uuid4().hex[:12].upper()
    first, second = f"{prefix}A", f"{prefix}B"
    rows = [
        (first, "ORDERS", "table", 3),
        (first, "MIXED_CASE", "table", 1),
        (first, "Mixed_Case", "table", 2),
        (first, "V_ORDERS", "view", 1),
        (second, "STAFF", "table", 5),
        (second, "PAYROLL", "table", 4),
    ]
    allowed = {f"{first}.ORDERS", f'{first}."Mixed_Case"', f"{first}.V_ORDERS", f"{second}.STAFF"}
    adapter = live_catalog_adapter
    with adapter.connection() as connection, connection.cursor() as cursor:
        repo = OracleIncrementalNl2SqlRepository(connection_factory=lambda: nullcontext(connection))
        try:
            for owner, name, kind, columns in rows:
                repo._insert_schema_table(
                    cursor,
                    SchemaTable(
                        owner=owner,
                        table_name=name,
                        logical_name=name,
                        table_type=kind,
                        columns=[
                            SchemaColumn(
                                column_name=f"C{index}",
                                logical_name=f"C{index}",
                                data_type="NUMBER",
                            )
                            for index in range(columns)
                        ],
                    ),
                    "2026-01-01T00:00:00",
                )

            assert repo.schema_owner_counts(allowed) == [(first, 2, 1, 6), (second, 1, 0, 5)]
            assert repo.schema_owner_counts({f"{second}.NO_SUCH_OBJECT"}) == []

            names: list[str] = []
            after: str | None = None
            while True:
                page = repo.search_schema_objects(
                    cursor=after,
                    limit=3,
                    query="",
                    owner="",
                    object_type="",
                    allowed_names=allowed,
                )
                assert (page.total, page.table_count, page.view_count) == (4, 3, 1)
                names += [f"{item.owner}.{item.object_name}" for item in page.items]
                after = page.next_cursor
                if not after:
                    break
            assert sorted(names) == sorted(
                [f"{first}.ORDERS", f"{first}.Mixed_Case", f"{first}.V_ORDERS", f"{second}.STAFF"]
            )
        finally:
            connection.rollback()
