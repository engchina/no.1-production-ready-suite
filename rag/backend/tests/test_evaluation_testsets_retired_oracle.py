"""テストセットの表だけを消す migration の実 Oracle のテスト（D-7476）。

未到達なら oracle_db fixture が skip する（CI の実 Oracle の job は skip を失敗にする）。
内容はすべて合成の値。
"""

from __future__ import annotations

from uuid import uuid4

from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from tests import _oracle_test_db

_CREATE = "20261105_4396_evaluation_testsets"
_RETIRE = "20261230_7476_retire_evaluation_testsets"


def test_migration_drops_only_the_testsets(oracle_schema_locked: None) -> None:
    sections = {item.name: item for item in oracle_schema_migration_sections()}
    prefix = f"pytest-{uuid4().hex[:12]}-"
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()

        def apply(name: str) -> None:
            for statement in split_sql_statements(sections[name].sql):
                cursor.execute(statement)

        def testset_tables() -> int:
            cursor.execute(
                "SELECT COUNT(*) FROM user_tables WHERE table_name = 'RAG_EVALUATION_TESTSETS'"
            )
            return int(cursor.fetchone()[0])

        try:
            apply(_CREATE)
            assert testset_tables() == 1
            cursor.execute(
                "INSERT INTO rag_evaluation_testsets (draft_id, user_id_hash, name, revision, "
                "item_count, confirmed_count, draft_json) "
                "VALUES (:id, 'synthetic', '合成のテストセット', 1, 0, 0, JSON('{}'))",
                {"id": f"{prefix}set"},
            )
            # テストセットで実行した過去の評価は、元の Excel と一緒に残る。
            cursor.execute(
                "INSERT INTO rag_evaluation_source_workbooks "
                "(workbook_id, file_name, content_sha256, byte_size, object_storage_path) "
                "VALUES (:id, '合成のテストセット-r1.xlsx', :sha256, 1, :id)",
                {"id": f"{prefix}book", "sha256": "0" * 64},
            )
            cursor.execute(
                "INSERT INTO rag_evaluation_jobs "
                "(job_id, kind, status, time_limit_seconds, source_workbook_id) "
                "VALUES (:id, 'run', 'SUCCEEDED', 60, :book)",
                {"id": f"{prefix}job", "book": f"{prefix}book"},
            )
            connection.commit()
            for _ in range(2):  # 2 回目は何も変えない（冪等）。
                apply(_RETIRE)
                assert testset_tables() == 0
            cursor.execute(
                "SELECT source_workbook_id FROM rag_evaluation_jobs WHERE job_id = :id",
                {"id": f"{prefix}job"},
            )
            assert cursor.fetchone()[0] == f"{prefix}book"
        finally:
            connection.rollback()
            apply(_RETIRE)
            for table, column in (
                ("rag_evaluation_jobs", "job_id"),
                ("rag_evaluation_source_workbooks", "workbook_id"),
            ):
                cursor.execute(
                    f"DELETE FROM {table} WHERE {column} LIKE :prefix", {"prefix": f"{prefix}%"}
                )
            connection.commit()
