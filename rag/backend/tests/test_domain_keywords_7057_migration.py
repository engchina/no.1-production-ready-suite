"""ドメインキーワードの保存値を消す migration を確かめる（#7057）。"""

from typing import Any
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient, _execute, _fetch_all
from app.rag.domain_keywords_7057_migration import retired_domain_keywords_sql
from app.rag.oracle_schema import (
    oracle_schema_migration_sections,
    oracle_schema_sections,
    split_sql_statements,
)


def test_migration_is_registered_as_destructive() -> None:
    """画面が止まることと消す範囲を承認の前に伝える（決定 D-619・D-7057）。"""
    name = "20261223_7057_retire_domain_keywords"
    section = next(item for item in oracle_schema_migration_sections() if item.name == name)

    assert section.sql == retired_domain_keywords_sql()
    assert "domain_keywords" in section.destructive_note
    # 新しい環境の表にも種別を持たない。
    current = {item.name: item.sql for item in oracle_schema_sections()}
    assert "domain_keywords" not in current["search_answer_profile_knowledge"]


@pytest.mark.usefixtures("oracle_db")
async def test_migration_removes_only_domain_keywords_and_can_run_again() -> None:
    table = "RAG_KW_TEST_" + uuid4().hex[:16].upper()
    [statement] = split_sql_statements(retired_domain_keywords_sql())
    sql = statement.replace("RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE", table).replace(
        "rag_search_answer_profile_knowledge", table
    )
    insert = f"INSERT INTO {table} (kind, payload_json) VALUES (:kind, JSON('{{\"v\":1}}'))"

    def verify(connection: Any) -> None:
        _execute(
            connection,
            f"CREATE TABLE {table} (kind VARCHAR2(32) NOT NULL, payload_json JSON NOT NULL, "
            f"CONSTRAINT {table}_KIND_CK CHECK "
            "(kind IN ('domain_keywords', 'approved_faq', 'runtime_knowledge')))",
            {},
        )
        try:
            for kind in ("domain_keywords", "approved_faq", "runtime_knowledge"):
                _execute(connection, insert, {"kind": kind})
            for _ in range(2):
                _execute(connection, sql, {})
            rows = _fetch_all(connection, f"SELECT kind FROM {table} ORDER BY kind", {})
            assert [row["kind"] for row in rows] == ["approved_faq", "runtime_knowledge"]
            with pytest.raises(Exception, match="ORA-02290"):
                _execute(connection, insert, {"kind": "domain_keywords"})
            # 制約だけが無い途中の状態からも、流し直せば終わる。
            _execute(connection, f"ALTER TABLE {table} DROP CONSTRAINT {table}_KIND_CK", {})
            _execute(connection, sql, {})
            with pytest.raises(Exception, match="ORA-02290"):
                _execute(connection, insert, {"kind": "domain_keywords"})
        finally:
            _execute(connection, f"DROP TABLE {table} PURGE", {})

    await OracleClient()._run_transaction(verify)
