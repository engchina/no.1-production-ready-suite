"""実 Oracle AI Database で、業務プロファイルとオブジェクトの一覧の自然順の keyset（#2765）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、一意な名前の一時の
業務プロファイルを作り、finally で必ず消す。合成カタログは同じ接続内で読み、最後にロールバックする。
"""

from __future__ import annotations

import os
import uuid
from contextlib import nullcontext
from typing import Any

import pytest

from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import Nl2SqlProfile, SchemaTable
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)


@pytest.fixture
def repository(live_catalog_adapter: OracleNl2SqlAdapter) -> OracleIncrementalNl2SqlRepository:
    return OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )


def _page_ids(repository: OracleIncrementalNl2SqlRepository, tag: str, direction: str) -> list[str]:
    ids: list[str] = []
    cursor: str | None = None
    while True:
        page = repository.search_profiles(
            cursor=cursor, limit=2, query=tag, include_archived=True, direction=direction
        )
        ids += [item.id for item in page.items]
        cursor = page.next_cursor
        if not cursor:
            return ids


def test_profiles_are_paged_in_natural_name_order(repository: Any) -> None:
    tag = uuid.uuid4().hex[:10]
    names = ["1", "2", "１０", "20", "a2b10", "b", "あ"]
    created: dict[str, Any] = {}
    try:
        # 名前と逆の順で作り、作成・更新の順ではなく名前の順になることを確かめる。
        for name in reversed(names):
            created[name] = repository.save_profile(
                Nl2SqlProfile(id=str(uuid.uuid4()), name=f"T2765_{tag}_{name}"),
                expected_etag=None,
            )
        expected = [created[name].id for name in names]
        assert _page_ids(repository, tag, "asc") == expected
        assert _page_ids(repository, tag, "desc") == list(reversed(expected))
    finally:
        for profile in created.values():
            repository.delete_profile(profile.id, expected_etag=profile.etag)


def test_schema_objects_keyset_pages_match_one_page(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    adapter = live_catalog_adapter
    prefix = "Q" + uuid.uuid4().hex[:12].upper()
    expected = [
        (prefix + owner, name) for owner in ("A", "B") for name in ("T1", "T2", "T１０", "T20")
    ]
    # 行数は、未取得・同じ値・桁の違う値を混ぜる（#7816）。
    counts = {"T1": 100, "T2": None, "T１０": 9, "T20": 9}
    with adapter.connection() as connection, connection.cursor() as cursor:
        repo = OracleIncrementalNl2SqlRepository(connection_factory=lambda: nullcontext(connection))
        try:
            for owner, name in reversed(expected):
                repo._insert_schema_table(
                    cursor,
                    SchemaTable(
                        owner=owner, table_name=name, logical_name=name, row_count=counts[name]
                    ),
                    "2026-01-01T00:00:00",
                )

            def read_pages(limit: int, sort: str = "name", direction: str = "asc") -> list[Any]:
                after: str | None = None
                items: list[tuple[str, str]] = []
                while True:
                    page = repo.search_schema_objects(
                        cursor=after,
                        limit=limit,
                        query="",
                        owner="",
                        owner_prefix=prefix,
                        object_type="",
                        allowed_names=None,
                        sort_key=sort,
                        direction=direction,
                    )
                    items.extend((item.owner, item.object_name) for item in page.items)
                    if not page.next_cursor:
                        return items
                    assert page.total == len(expected)
                    assert page.items and len(items) < len(expected)
                    after = page.next_cursor

            assert read_pages(60) == expected
            assert read_pages(3) == expected

            # 同じ行数は、どちらの向きでも名前の昇順。未取得は末尾。
            ascending = [
                (prefix + owner, name)
                for names in (("T１０", "T20"), ("T1",), ("T2",))
                for owner in ("A", "B")
                for name in names
            ]
            descending = ascending[4:6] + ascending[:4] + ascending[6:]

            for limit in (60, 3, 1):
                assert read_pages(limit, "name", "desc") == expected[::-1]
                assert read_pages(limit, "owner") == expected
                assert read_pages(limit, "owner", "desc") == expected[4:] + expected[:4]
                assert read_pages(limit, "row_count") == ascending
                assert read_pages(limit, "row_count", "desc") == descending
        finally:
            connection.rollback()
