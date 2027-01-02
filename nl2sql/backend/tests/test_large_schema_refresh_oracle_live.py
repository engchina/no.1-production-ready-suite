"""実 Oracle で、対象・ケース・コメントが上限の大きさでも保存できるかを確かめる（#7793・#7794）。

`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ実行する。合成の表を作り、最後に表と保存した行を
消す。
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any
from uuid import uuid4

import pytest
from test_nl2sql_incremental_state import _incremental_service, _table
from test_nl2sql_quality_evaluation import _evaluation_job

from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import (
    SchemaCatalog,
    SchemaRefreshJobStatus,
    SchemaRefreshMode,
    SchemaRefreshTargetObject,
)
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.quality_evaluation_models import QualityEvaluationCase
from app.features.nl2sql.quality_evaluation_store import OracleQualityEvaluationRepository
from app.features.settings.system_schema import MIGRATIONS, split_migration_sql

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

_SNAPSHOT_TABLES = (
    "NL2SQL_SCHEMA_DEPENDENCIES",
    "NL2SQL_SCHEMA_OBJECTS",  # 列と制約は CASCADE で消える
    "NL2SQL_SCHEMA_CATALOG_HEAD",
)


def _comment(text: str) -> str:
    """Oracle のコメントの上限ちょうど（4,000 バイト）の文。"""
    body = text * (4000 // len(text.encode()))
    return body + "x" * (4000 - len(body.encode()))


@pytest.fixture
def repository(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> Iterator[OracleIncrementalNl2SqlRepository]:
    """一度も取得していない DB だけを使い、終わったら取得前に戻す（ほかの検査に残さない）。"""
    repo = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    assert repo.get_catalog_head().catalog_version == 0, "使い捨ての DB で実行してください。"
    # 全体の取得に切り替わらないよう、空の一覧を先に保存する（#7709）。
    repo.apply_schema_refresh(
        catalog=SchemaCatalog(refreshed_at="2027-01-02T00:00:00+00:00", tables=[]),
        manifest={},
        changed_keys=set(),
        deleted_keys=set(),
    )
    try:
        yield repo
    finally:
        with live_catalog_adapter.connection() as conn, conn.cursor() as cur:
            for table in _SNAPSHOT_TABLES:
                cur.execute(f"DELETE FROM {table}")
            conn.commit()


def test_refresh_of_120_targets_keeps_4000_byte_comments(
    repository: OracleIncrementalNl2SqlRepository,
    live_catalog_adapter: OracleNl2SqlAdapter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = live_catalog_adapter
    name = "Q" + uuid4().hex[:14].upper()
    table, view = f"{name}T", f"{name}V"
    long_comment = _comment("長い説明")
    # 検索で比べる形（NFKC）にすると 2 倍の長さになる文字。
    expanding_comment = _comment("㌔")
    service = _incremental_service(repository)
    monkeypatch.setattr(service, "_oracle_adapter", adapter)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    with adapter.connection() as conn, conn.cursor() as cur, ExitStack() as cleanup:
        cur.execute("SELECT USER FROM DUAL")
        owner = str(cur.fetchone()[0])
        cur.execute(f"CREATE TABLE {table} (K NUMBER)")
        cleanup.callback(cur.execute, f"DROP TABLE {table} PURGE")
        cur.execute(f"CREATE VIEW {view} AS SELECT K FROM {table}")
        cleanup.callback(cur.execute, f"DROP VIEW {view}")
        cur.execute(f"COMMENT ON TABLE {table} IS '{long_comment}'")
        cur.execute(f"COMMENT ON COLUMN {table}.K IS '{long_comment}'")
        cur.execute(f"COMMENT ON TABLE {view} IS '{expanding_comment}'")
        names = [table, view, *(f"{name}{index}" for index in range(118))]
        job = service.start_schema_refresh_job(
            dispatch=False,
            mode=SchemaRefreshMode.TARGETED,
            source="test-7793",
            target_objects=[
                SchemaRefreshTargetObject(owner=owner, object_name=item) for item in names
            ],
        )
        cleanup.callback(conn.commit)
        cleanup.callback(
            cur.execute,
            "DELETE FROM NL2SQL_SCHEMA_REFRESH_JOBS WHERE JOB_ID = :job_id",
            {"job_id": job.job_id},
        )
        assert len(job.model_dump_json()) > 8192
        assert service._run_schema_refresh_job(job.job_id)

        saved = repository.get_refresh_job(job.job_id)
        assert saved is not None
        assert (saved.status, saved.error_code, saved.changed_objects) == (
            SchemaRefreshJobStatus.DONE,
            "",
            2,
        )
        assert len(saved.target_objects) == 120
        detail = repository.get_schema_object(owner, table)
        assert detail is not None
        assert (detail.table.comment, detail.table.logical_name) == (long_comment, long_comment)
        assert detail.table.columns[0].comment == long_comment
        view_detail = repository.get_schema_object(owner, view)
        assert view_detail is not None and view_detail.table.comment == expanding_comment
        # 長いコメントがあっても、一覧の検索が動く。
        for query, expected in (("長い説明", [table]), ("キロキロ", [view])):
            page = repository.search_schema_objects(
                cursor=None,
                limit=10,
                query=query,
                owner=owner,
                query_scope="name_comment",
                object_type="",
                allowed_names=None,
            )
            assert [item.object_name for item in page.items] == expected


def test_one_failed_object_keeps_its_previous_content(
    repository: OracleIncrementalNl2SqlRepository,
) -> None:
    names = ("QA", "QB", "QC")
    keys = {("APP", name) for name in names}

    def apply(comment: str, bad: str, failed: list[tuple[str, str]]) -> None:
        tables = [_table(name, comment=comment) for name in names]
        tables[1].comment = bad
        repository.apply_schema_refresh(
            catalog=SchemaCatalog(refreshed_at="2027-01-02T00:00:00+00:00", tables=tables),
            manifest=dict.fromkeys(keys, comment),
            changed_keys=keys,
            deleted_keys=set(),
            on_object_failed=lambda key, _exc: failed.append(key),
        )

    failed: list[tuple[str, str]] = []
    apply("before", "before", failed)
    assert failed == []
    apply("after", "x" * 5000, failed)

    assert failed == [("APP", "QB")]
    comments = {
        item.table_name: item.comment
        for item in repository.load_catalog().tables
        if item.table_name in names
    }
    assert comments == {"QA": "after", "QB": "before", "QC": "after"}
    # 次の再取得でもう一度試すよう、保存できなかった対象の DDL の時刻は進めない。
    assert repository.schema_manifest()[("APP", "QB")] == "before"


def test_evaluation_with_100_cases_is_saved(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    store = OracleQualityEvaluationRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    job = _evaluation_job(f"test-7793-{uuid4().hex}").model_copy(
        update={
            "cases": [
                QualityEvaluationCase(
                    case_no=index,
                    case_id=str(index),
                    excel_row=index + 1,
                    question="区分ごとの件数を表示",
                    expected_sql="SELECT C, COUNT(*) FROM T GROUP BY C",
                )
                for index in range(1, 101)
            ]
        }
    )
    try:
        store.save_job(job)
        store.save_job(job)  # MERGE の UPDATE の側
        assert store.get_job(job.job_id) == job
    finally:
        with live_catalog_adapter.connection() as conn, conn.cursor() as cur:
            cur.execute("DELETE FROM NL2SQL_EVALUATION_JOBS WHERE JOB_ID = :id", {"id": job.job_id})
            conn.commit()


def test_migration_widens_existing_tables_twice(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    prefix = f"T{uuid4().hex[:10].upper()}"
    tables = ("OBJECTS", "COLUMNS", "CONSTRAINTS")

    def statements(version: int) -> list[str]:
        sql = next(item for item in MIGRATIONS if item.version == version).path.read_text(
            encoding="utf-8"
        )
        return [
            re.sub(r"\b(PK_|FK_)?NL2SQL_SCHEMA_", rf"\g<1>{prefix}_", item)
            for item in split_migration_sql(sql)
        ]

    created: list[Any] = [
        ddl
        for ddl in statements(3)
        if re.match(rf"\s*CREATE TABLE {prefix}_({'|'.join(tables)})\b", ddl)
    ]
    assert len(created) == 3
    with (
        live_catalog_adapter.connection() as conn,
        conn.cursor() as cur,
        ExitStack() as cleanup,
    ):
        for suffix, ddl in zip(tables, created, strict=True):
            cur.execute(ddl)
            cleanup.callback(cur.execute, f"DROP TABLE {prefix}_{suffix} CASCADE CONSTRAINTS PURGE")
        cur.execute(
            f"INSERT INTO {prefix}_OBJECTS (OWNER_NAME, OBJECT_NAME, OBJECT_TYPE, COMMENTS) "
            "VALUES ('APP', 'T', 'TABLE', 'before')"
        )
        for _ in range(2):
            for statement in statements(35):
                cur.execute(statement)
        cur.execute(
            "SELECT COLUMN_NAME, DATA_LENGTH, CHAR_USED FROM USER_TAB_COLUMNS "
            "WHERE TABLE_NAME LIKE :prefix "
            "AND COLUMN_NAME IN ('LOGICAL_NAME', 'COMMENTS', 'CONSTRAINT_TEXT')",
            {"prefix": f"{prefix}%"},
        )
        assert sorted(cur.fetchall()) == [
            ("COMMENTS", 4000, "B"),
            ("COMMENTS", 4000, "B"),
            ("CONSTRAINT_TEXT", 4000, "B"),
            ("LOGICAL_NAME", 4000, "B"),
            ("LOGICAL_NAME", 4000, "B"),
        ]
        cur.execute(f"SELECT COMMENTS FROM {prefix}_OBJECTS")
        assert cur.fetchall() == [("before",)]
