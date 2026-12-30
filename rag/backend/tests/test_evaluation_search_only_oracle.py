"""RAG 検索以外の評価と比較した評価を消す migration の実 Oracle のテスト（#7456）。

未到達なら oracle_db fixture が skip する（CI の実 Oracle の job は skip を失敗にする）。
内容はすべて合成の値。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest

from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from tests import _oracle_test_db

_MIGRATION = "20261230_7456_evaluation_search_only"
_LEGACY_MIGRATIONS = (
    "20261110_4811_evaluation_job_visibility",
    "20261117_5340_evaluation_job_answer_mode",
)


def _apply(cursor: Any, name: str) -> None:
    section = next(item for item in oracle_schema_migration_sections() if item.name == name)
    for statement in split_sql_statements(section.sql):
        cursor.execute(statement)


def _ids(cursor: Any, table: str, column: str, prefix: str) -> set[str]:
    cursor.execute(
        f"SELECT {column} FROM {table} WHERE {column} LIKE :prefix",
        {"prefix": f"{prefix}%"},
    )
    return {str(row[0]).removeprefix(prefix) for row in cursor.fetchall()}


@pytest.fixture
def legacy_schema(oracle_db: None) -> Iterator[tuple[Any, str]]:
    """評価の job の表に、外した 2 つの列を旧い migration で戻す（後で今の形にそろえる）。"""
    prefix = f"pytest-{uuid4().hex[:12]}-"
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        try:
            for name in _LEGACY_MIGRATIONS:
                _apply(cursor, name)
            cursor.execute("ALTER TABLE rag_evaluation_jobs DROP (expanded, generate_answer)")
            yield cursor, prefix
        finally:
            connection.rollback()
            _apply(cursor, _MIGRATION)
            for table, column in (
                ("rag_evaluation_jobs", "job_id"),
                ("rag_evaluation_runs", "evaluation_run_id"),
                ("rag_evaluation_source_workbooks", "workbook_id"),
            ):
                cursor.execute(
                    f"DELETE FROM {table} WHERE {column} LIKE :prefix",
                    {"prefix": f"{prefix}%"},
                )
            connection.commit()


def test_migration_keeps_only_search_evaluations_without_comparison(
    legacy_schema: tuple[Any, str],
) -> None:
    cursor, prefix = legacy_schema
    # 元の Excel: 消す評価だけ・残す評価だけ・両方・どの評価も使っていない。
    for name in ("retired", "kept", "shared", "unused"):
        cursor.execute(
            "INSERT INTO rag_evaluation_source_workbooks "
            "(workbook_id, file_name, content_sha256, byte_size, object_storage_path) "
            "VALUES (:id, 'synthetic.xlsx', :sha256, 1, :path)",
            {"id": prefix + name, "sha256": "0" * 64, "path": f"{prefix}{name}"},
        )
    # (名前, 回答の方法, 比較したプロファイル, 元の Excel)
    jobs = (
        ("search", "search", None, "kept"),
        ("search-shared", "search", None, "shared"),
        ("chat", "chat", None, "retired"),
        ("chat-shared", "chat", None, "shared"),
        ("unrecorded", None, None, "retired"),
        ("compared", "search", "profile-b", "retired"),
    )
    for name, mode, compared, workbook in jobs:
        cursor.execute(
            "INSERT INTO rag_evaluation_jobs (job_id, kind, status, time_limit_seconds, "
            "answer_mode, compare_search_answer_profile_id, source_workbook_id) "
            "VALUES (:id, 'run', 'SUCCEEDED', 60, :answer_mode, :compared, :workbook)",
            {
                "id": prefix + name,
                "answer_mode": mode,
                "compared": compared,
                "workbook": prefix + workbook,
            },
        )
        cursor.execute(
            "INSERT INTO rag_evaluation_job_case_results "
            "(job_id, pass_index, case_index, case_id, result_json) "
            "VALUES (:id, 0, 0, 'row-2', JSON('{}'))",
            {"id": prefix + name},
        )
        request = {
            **({"answer_mode": mode} if mode else {}),
            "compare_search_answer_profile_id": compared,
        }
        cursor.execute(
            "INSERT INTO rag_evaluation_runs "
            "(evaluation_run_id, request_json, result_json, result_sha256) "
            "VALUES (:id, JSON(:request), JSON('{}'), :sha256)",
            {"id": prefix + name, "request": json.dumps(request), "sha256": "0" * 64},
        )

    for _ in range(2):  # 2 回目は何もしない（冪等）。
        _apply(cursor, _MIGRATION)

        kept = {"search", "search-shared"}
        assert _ids(cursor, "rag_evaluation_jobs", "job_id", prefix) == kept
        assert _ids(cursor, "rag_evaluation_job_case_results", "job_id", prefix) == kept
        assert _ids(cursor, "rag_evaluation_runs", "evaluation_run_id", prefix) == kept
        # 使われなくなった Excel は、ファイルと一緒に消す片付けに任せるので、行を残す。
        assert _ids(cursor, "rag_evaluation_source_workbooks", "workbook_id", prefix) == {
            "retired",
            "kept",
            "shared",
            "unused",
        }
        cursor.execute(
            "SELECT COUNT(*) FROM user_tab_columns WHERE table_name = 'RAG_EVALUATION_JOBS' "
            "AND column_name IN ('ANSWER_MODE', 'COMPARE_SEARCH_ANSWER_PROFILE_ID')"
        )
        assert cursor.fetchone()[0] == 0
        # 残した評価は「拡張あり」がオフで、回答を生成した評価になる。
        cursor.execute(
            "SELECT DISTINCT expanded, generate_answer FROM rag_evaluation_jobs "
            "WHERE job_id LIKE :prefix",
            {"prefix": f"{prefix}%"},
        )
        assert cursor.fetchall() == [(0, 1)]
