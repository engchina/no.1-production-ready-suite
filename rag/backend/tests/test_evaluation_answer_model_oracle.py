"""評価の job に回答したモデルを残す migration と読み書きの実 Oracle のテスト（#7472・D-7456）。

未到達なら oracle_db fixture が skip する（CI の実 Oracle の job は skip を失敗にする）。
内容はすべて合成の値。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient
from app.rag.evaluation_jobs import (
    EvaluationJobRecord,
    EvaluationJobViewer,
    OracleEvaluationJobStore,
)
from app.rag.oracle_schema import oracle_schema_migration_sections, split_sql_statements
from tests import _oracle_test_db

_MIGRATION = "20261230_7472_evaluation_answer_model"


@pytest.fixture
def prefix(oracle_db: None) -> Iterator[str]:
    value = f"pytest-{uuid4().hex[:12]}-"
    yield value
    with _oracle_test_db._schema_connection() as connection:
        connection.cursor().execute(
            "DELETE FROM rag_evaluation_jobs WHERE job_id LIKE :prefix", {"prefix": f"{value}%"}
        )
        connection.commit()


def test_migration_fills_the_model_of_finished_evaluations(prefix: str) -> None:
    def result(model: str) -> str:
        return json.dumps({"run_manifest": {"models": {"answer": model}}})

    # 名前: (回答を生成したか, 結果, 移行の後のモデル)
    jobs = {
        "finished": (1, result("synthetic.model-a"), "synthetic.model-a"),
        "unverified": (1, result("unverified"), None),
        "without-answer": (0, result("synthetic.model-a"), None),
        "without-manifest": (1, "{}", None),
        "failed": (1, None, None),
    }
    section = next(item for item in oracle_schema_migration_sections() if item.name == _MIGRATION)
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute("ALTER TABLE rag_evaluation_jobs DROP (answer_model_id)")
        try:
            for name, (generate_answer, result_json, _) in jobs.items():
                cursor.execute(
                    "INSERT INTO rag_evaluation_jobs (job_id, kind, status, time_limit_seconds, "
                    "generate_answer, result_json) "
                    "VALUES (:id, 'run', :status, 60, :generate_answer, JSON(:result))",
                    {
                        "id": prefix + name,
                        "status": "SUCCEEDED" if result_json else "FAILED",
                        "generate_answer": generate_answer,
                        "result": result_json,
                    },
                )
            connection.commit()
        finally:
            for _ in range(2):  # 2 回目は何も変えない（冪等）。
                for statement in split_sql_statements(section.sql):
                    cursor.execute(statement)
            connection.commit()
        cursor.execute(
            "SELECT job_id, answer_model_id FROM rag_evaluation_jobs WHERE job_id LIKE :prefix",
            {"prefix": f"{prefix}%"},
        )
        filled = {str(row[0]).removeprefix(prefix): row[1] for row in cursor.fetchall()}
    assert filled == {name: model for name, (_, _, model) in jobs.items()}


async def test_running_job_keeps_the_model_it_started_with(prefix: str) -> None:
    store = OracleEvaluationJobStore(OracleClient())
    viewer = EvaluationJobViewer(
        tenant_id_hash=None,
        user_id_hash=None,
        allowed_search_answer_profile_ids=None,
        all_users_visible=True,
    )
    for name, model in (("named", "synthetic.model-a"), ("empty", None)):
        await store.create(
            EvaluationJobRecord(
                job_id=prefix + name,
                kind="run",
                status="RUNNING",
                total_cases=1,
                time_limit_seconds=60,
                created_at=datetime.now(UTC),
                lease_owner="synthetic-worker",
                answer_model_id=model,
            )
        )
        record = await store.get(prefix + name, viewer=viewer)
        assert record is not None and record.answer_model_id == model
    listed, _ = await store.list_visible(viewer=viewer, offset=0, limit=100)
    models = {record.job_id: record.answer_model_id for record in listed}
    assert models[prefix + "named"] == "synthetic.model-a"
    assert models[prefix + "empty"] is None
