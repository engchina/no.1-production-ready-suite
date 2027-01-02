"""CLOB の列へ書く長い文字列は、共通の実行で CLOB として bind する（#7793）。

実 Oracle での保存は ``test_large_schema_refresh_oracle_live.py`` が確かめる。
"""

from __future__ import annotations

import ast
import re
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import oracledb
import pytest
from test_nl2sql_quality_evaluation import _evaluation_job

from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import (
    SchemaRefreshJob,
    SchemaRefreshMode,
    SchemaRefreshTargetObject,
)
from app.features.nl2sql.oracle_lob import CLOB_BIND_BYTES, execute_with_clob
from app.features.nl2sql.quality_evaluation_models import QualityEvaluationCase
from app.features.nl2sql.quality_evaluation_store import OracleQualityEvaluationRepository

_APP = Path(__file__).resolve().parents[1] / "app"
# CLOB の列へ書く SQL が使う bind の名前。
_CLOB_BINDS = re.compile(r":(payload|payload_json|turn_json|detail|samples|scope_expression)\b")


class _Database:
    """実行した SQL と、その実行に指定した bind の型を記録する。"""

    rowcount = 1

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
        self._sizes: dict[str, Any] = {}

    @contextmanager
    def connection(self) -> Any:
        yield self

    cursor = connection

    def setinputsizes(self, **sizes: Any) -> None:
        self._sizes = sizes

    def execute(self, sql: str, binds: Any = None) -> None:
        self.calls.append((sql, dict(binds or {}), self._sizes))
        self._sizes = {}

    def commit(self) -> None:
        pass

    def rollback(self) -> None:
        pass


def test_only_long_strings_are_bound_as_clob() -> None:
    database = _Database()
    binds = {
        "short": "a" * (CLOB_BIND_BYTES - 1),
        "ascii": "a" * CLOB_BIND_BYTES,
        "multibyte": "あ" * 1400,  # 4,200 バイト
        "number": 10**6,
        "empty": None,
    }

    execute_with_clob(database, "UPDATE T SET A = :ascii", binds)
    execute_with_clob(database, "UPDATE T SET A = :short", {"short": "a"})

    clob = oracledb.DB_TYPE_CLOB
    assert [sizes for _sql, _binds, sizes in database.calls] == [
        {"ascii": clob, "multibyte": clob},
        {},
    ]
    assert database.calls[0][1] == binds


def test_refresh_job_with_120_targets_is_saved_as_clob() -> None:
    database = _Database()
    job = SchemaRefreshJob(
        job_id="refresh",
        created_at="2027-01-02T00:00:00Z",
        mode=SchemaRefreshMode.TARGETED,
        target_objects=[
            SchemaRefreshTargetObject(owner="APP", object_name=f"T{index}") for index in range(120)
        ],
    )

    OracleIncrementalNl2SqlRepository(connection_factory=database.connection).save_refresh_job(job)

    sql, binds, sizes = database.calls[0]
    assert sql.startswith("MERGE INTO NL2SQL_SCHEMA_REFRESH_JOBS")
    assert len(binds["payload"].encode()) > 8192
    assert sizes == {"payload": oracledb.DB_TYPE_CLOB}


@pytest.mark.parametrize("method", ["save_job", "save_job_if_active"])
def test_evaluation_with_100_cases_is_saved_as_clob(method: str) -> None:
    database = _Database()
    job = _evaluation_job("job").model_copy(
        update={
            "cases": [
                QualityEvaluationCase(
                    case_no=index,
                    case_id=str(index),
                    excel_row=index + 1,
                    question="件数を表示",
                    expected_sql="SELECT COUNT(*) FROM T",
                )
                for index in range(1, 101)
            ]
        }
    )

    getattr(OracleQualityEvaluationRepository(connection_factory=database.connection), method)(job)

    assert len(database.calls[0][1]["payload"].encode()) > 8192
    assert database.calls[0][2] == {"payload": oracledb.DB_TYPE_CLOB}


def test_clob_columns_are_written_only_through_the_common_function() -> None:
    direct = []
    for path in sorted(_APP.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "execute"
                and node.args
            ):
                continue
            sql = " ".join(
                item.value
                for item in ast.walk(node.args[0])
                if isinstance(item, ast.Constant) and isinstance(item.value, str)
            )
            if re.search(r"\b(INSERT|UPDATE|MERGE)\b", sql) and _CLOB_BINDS.search(sql):
                direct.append(f"{path.relative_to(_APP)}:{node.lineno}")
    assert direct == []
