"""公開版が変わっても前の評価の生成 SQL と判定が残ることを実 DB で確かめる。"""

from __future__ import annotations

import os
from contextlib import ExitStack
from uuid import uuid4

import pytest
from test_nl2sql_quality_evaluation_ontology import _PROFILE_ID, _nl2sql, _Published, _xlsx

from app.features.nl2sql.models import Nl2SqlEngine
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJudge,
    QualityEvaluationStatus,
    QualityEvaluationVerdict,
)
from app.features.nl2sql.quality_evaluation_service import QualityEvaluationService
from app.features.nl2sql.quality_evaluation_store import OracleQualityEvaluationRepository
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)


def test_select_ai_evaluation_snapshots_across_publications(
    live_catalog_adapter: OracleNl2SqlAdapter, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_quality_evaluation_worker_mode", "external")
    nl2sql, calls = _nl2sql(monkeypatch)
    published = _Published(monkeypatch, nl2sql, uuid4().hex)
    connect = live_catalog_adapter.connection
    repo = OracleQualityEvaluationRepository(connection_factory=connect)
    truth = {"SELECT 1 FROM dual": 1, "SELECT 2 FROM dual": 2}
    correct = QualityEvaluationVerdict.CORRECT
    incorrect = QualityEvaluationVerdict.INCORRECT

    def judge(_question: str, expected: str, sql: str, *_: object) -> QualityEvaluationJudge:
        # 許可した合成 SQL だけを実行する。モデルの応答は固定して永続化の経路を検査する。
        assert sql in truth
        with connect() as conn, conn.cursor() as cur:
            cur.execute(sql)
            observed = cur.fetchone()[0]
        return QualityEvaluationJudge(
            verdict=correct if truth[expected] == observed else incorrect,
            confidence=1,
            summary="合成値の照合",
        )

    service = QualityEvaluationService(nl2sql, repository=repo, judge_runner=judge)
    engine = Nl2SqlEngine.SELECT_AI
    jobs = {}
    with ExitStack() as cleanup:
        for _ in range(2):
            published.release = uuid4().hex
            job = service.submit(
                profile_id=_PROFILE_ID,
                engines=[engine],
                repeat_count=1,
                content=_xlsx(
                    [
                        ["A", "合成の質問A", "SELECT 1 FROM dual"],
                        ["B", "合成の質問B", "SELECT 2 FROM dual"],
                    ]
                ),
                filename="synthetic.xlsx",
            )
            cleanup.callback(repo.delete_job, job.job_id)
            service.run_job(job_id=job.job_id)
            jobs[job.job_id] = published.release
            assert len(calls) == 2
            assert all(
                call["engine"] == engine and published.release in call["ontology_context"]
                for call in calls
            )
            calls.clear()
        assert len(jobs) == 2
        fresh = OracleQualityEvaluationRepository(connection_factory=connect)
        for job_id, release in jobs.items():
            saved = fresh.get_job(job_id)
            assert saved and saved.status == QualityEvaluationStatus.COMPLETED
            assert saved.ontology_release_id == release
            rows = fresh.all_results(job_id)
            assert len(rows) == 2
            assert {r.case_id: r.verdict for r in rows} == {"A": correct, "B": incorrect}
            assert all(r.engine == engine and r.generated_sql == "SELECT 1 FROM dual" for r in rows)
