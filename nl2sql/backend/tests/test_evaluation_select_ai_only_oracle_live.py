"""migration 034 の文を、一意な名前の一時の表を使って実 Oracle で流す（D-7429）。

ほかの方式の評価だけが消え、混ぜて測った評価は Select AI の分だけになり、列と一意制約が
作り直ること、もう一度流しても変わらないことを確かめる。
"""

from __future__ import annotations

import json
import os
import re
import uuid
from contextlib import suppress
from typing import Any

import pytest
import test_nl2sql_db_admin_chat_history_oracle_live as db_admin_live

from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.settings.system_schema import MIGRATIONS, split_migration_sql

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

live_settings = db_admin_live.live_settings

_JOBS = {
    "mixed": ["select_ai", "enterprise_ai_direct"],
    "clean": ["select_ai", "enterprise_ai_direct"],
    "select": ["select_ai"],
    "other": ["select_ai_agent"],
}


def test_migration_keeps_only_the_select_ai_results_on_oracle(live_settings: Any) -> None:
    prefix = f"T{uuid.uuid4().hex[:10].upper()}"

    def remap(sql: str) -> str:
        return re.sub(
            r"\b(NL2SQL_EVALUATION_|NL2SQL_STATE_DOCUMENTS|UX_NL2SQL_EVAL)", rf"{prefix}_\1", sql
        )

    statements = split_migration_sql(
        next(item for item in MIGRATIONS if item.version == 34).path.read_text(encoding="utf-8")
    )
    with (
        OracleNl2SqlAdapter(settings=live_settings).connection() as connection,
        connection.cursor() as cursor,
    ):
        try:
            for ddl in split_migration_sql(
                next(item for item in MIGRATIONS if item.version == 8).path.read_text(
                    encoding="utf-8"
                )
            ):
                if ddl.lstrip().upper().startswith("CREATE TABLE"):
                    # 名前つきの制約は表と別の名前空間なので、接頭辞を付けて本物と分ける。
                    cursor.execute(re.sub(r"\b(PK|FK|CK)_NL2SQL", rf"{prefix}_\1", remap(ddl)))
            for job_id, engines in _JOBS.items():
                cursor.execute(
                    remap(
                        "INSERT INTO NL2SQL_EVALUATION_JOBS (JOB_ID, STATUS, PROFILE_ID,"
                        " PAYLOAD_JSON) VALUES (:1, 'completed_with_errors', 'p', :2)"
                    ),
                    [
                        job_id,
                        json.dumps(
                            {
                                "status": "completed_with_errors",
                                "engines": engines,
                                "engine_summaries": [],
                                "running_attempts": [],
                                "total_attempts": 2 * len(engines),
                                "completed_attempts": 2 * len(engines),
                            }
                        ),
                    ],
                )
                for engine in engines:
                    for case_no in (1, 2):
                        # clean は、ほかの方式だけが失敗した評価。
                        failed = case_no == 2 and (job_id, engine) != ("clean", "select_ai")
                        cursor.execute(
                            remap(
                                "INSERT INTO NL2SQL_EVALUATION_RESULTS (RESULT_ID, JOB_ID, CASE_NO,"
                                " ENGINE, REPETITION_NO, RESULT_STATUS, VERDICT, PAYLOAD_JSON)"
                                " VALUES (:1, :2, :3, :4, 1, :5, 'correct', :6)"
                            ),
                            [
                                uuid.uuid4().hex,
                                job_id,
                                case_no,
                                engine,
                                "error" if failed else "completed",
                                json.dumps(
                                    {
                                        "engine": engine,
                                        # 4000 バイトを超える SQL も成功と数える。
                                        "generated_sql": "" if failed else "SELECT 1" + " " * 9000,
                                        "generation_error": "x" if failed else "",
                                    }
                                ),
                            ],
                        )
            cursor.execute(
                remap(
                    "CREATE TABLE NL2SQL_STATE_DOCUMENTS (COLLECTION VARCHAR2(64),"
                    " PAYLOAD_JSON CLOB CHECK (PAYLOAD_JSON IS JSON))"
                )
            )
            cursor.execute(
                remap("INSERT INTO NL2SQL_STATE_DOCUMENTS VALUES ('jobs', :1)"),
                [json.dumps({"phase": "failed", "failed_phase": "rebuilding_agent_assets"})],
            )
            for _ in range(2):
                for statement in statements:
                    cursor.execute(remap(statement))
                cursor.execute(remap("SELECT PAYLOAD_JSON FROM NL2SQL_STATE_DOCUMENTS"))
                assert cursor.fetchone() == ({"phase": "failed", "failed_phase": "verifying"},)
                cursor.execute(remap("SELECT JOB_ID, STATUS FROM NL2SQL_EVALUATION_JOBS"))
                assert dict(cursor.fetchall()) == {
                    "mixed": "completed_with_errors",
                    "clean": "completed",
                    "select": "completed_with_errors",
                }
                cursor.execute(remap("SELECT JOB_ID, PAYLOAD_JSON FROM NL2SQL_EVALUATION_JOBS"))
                expected = {
                    "status": "completed_with_errors",
                    "total_attempts": 2,
                    "completed_attempts": 2,
                    "success_count": 1,
                    "error_count": 1,
                }
                assert dict(cursor.fetchall()) == {
                    "mixed": expected,
                    "clean": expected
                    | {"status": "completed", "success_count": 2, "error_count": 0},
                    "select": expected,
                }
                cursor.execute(
                    remap(
                        "SELECT COUNT(*), COUNT(JSON_VALUE(PAYLOAD_JSON, '$.engine'))"
                        " FROM NL2SQL_EVALUATION_RESULTS"
                    )
                )
                assert cursor.fetchone() == (6, 0)
                cursor.execute(
                    "SELECT COLUMN_NAME FROM USER_CONS_COLUMNS WHERE CONSTRAINT_NAME = :1"
                    " ORDER BY POSITION",
                    [f"{prefix}_UX_NL2SQL_EVAL_ATTEMPT"],
                )
                assert [row[0] for row in cursor.fetchall()] == [
                    "JOB_ID",
                    "CASE_NO",
                    "REPETITION_NO",
                ]
        finally:
            connection.rollback()
            for table in ("EVALUATION_RESULTS", "EVALUATION_JOBS", "STATE_DOCUMENTS"):
                with suppress(Exception):
                    cursor.execute(f"DROP TABLE {prefix}_NL2SQL_{table} PURGE")
