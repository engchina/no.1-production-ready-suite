"""`inprocess` でも、job を種類ごとに 1 件ずつ動かし、待っただけで終わらせない（#7613）。"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any

import pytest
from test_nl2sql_markdown_unification import prepared_workspace
from test_nl2sql_ontology_build import _FakeEnterpriseAiClient
from test_nl2sql_ontology_definitions import runtime
from test_nl2sql_profile_assets_lock import _Suite
from test_nl2sql_quality_evaluation import _create_sample_profile, _judge, _xlsx

from app.features.nl2sql import ontology_markdown_workspace as workspace_module
from app.features.nl2sql.models import Nl2SqlProfile
from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.quality_evaluation_service import QualityEvaluationService
from app.features.nl2sql.quality_evaluation_store import MemoryQualityEvaluationRepository
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore
from app.settings import get_settings

_JOBS = 3


class _Probe:
    """実行の入口を包み、同時に動いた数を数える。"""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, owner: Any, name: str) -> None:
        self.running = self.most_running = 0
        lock, original = threading.Lock(), getattr(owner, name)

        def run(*args: Any, **kwargs: Any) -> Any:
            with lock:
                self.running += 1
                self.most_running = max(self.most_running, self.running)
            time.sleep(0.02)
            try:
                return original(*args, **kwargs)
            finally:
                with lock:
                    self.running -= 1

        monkeypatch.setattr(owner, name, run)


def _statuses_until(read: Callable[[], list[str]], finished: set[str]) -> list[str]:
    for _ in range(2000):
        statuses = read()
        if set(statuses) <= finished:
            return statuses
        time.sleep(0.01)
    raise AssertionError(statuses)


def test_builds_wait_for_the_previous_one(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "inprocess")
    rt, legacy = runtime()
    legacy._enterprise_ai_client = _FakeEnterpriseAiClient("{}", configured=False)
    profile: Nl2SqlProfile = legacy.get_profile("sales")
    monkeypatch.setattr(legacy, "get_profile", lambda key: profile.model_copy(update={"id": key}))
    service = OntologyBuildService(rt)
    probe = _Probe(monkeypatch, service, "_run_safely")

    def read() -> list[str]:
        jobs = [service.get(job_id) for job_id in ids]
        return [job.status.value for job in jobs if job]

    with service._run_lock:  # 前の構築が動いている
        with monkeypatch.context() as short:
            short.setattr(settings, "nl2sql_ontology_build_timeout_seconds", 0.05)
            short.setattr(settings, "nl2sql_ontology_build_lease_seconds", 0.05)
            ids = [service.start(f"p{i}", business_text="受注。").id for i in range(_JOBS)]
            time.sleep(0.1)
            assert read() == ["queued"] * _JOBS
        assert probe.most_running == 0
    finished = {"succeeded", "succeeded_with_warnings"}
    assert len(_statuses_until(read, finished)) == _JOBS
    assert probe.most_running == 1


def test_preparations_wait_for_the_previous_one(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    _rt, workspace, _, previous = prepared_workspace()
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "inprocess")
    probe = _Probe(monkeypatch, workspace, "run_preparation")

    def read() -> list[str]:
        return [workspace.preparation("sales", key)["status"] for key in ids]

    with workspace_module._preparation_run_lock, monkeypatch.context() as short:
        short.setattr(settings, "nl2sql_ontology_preparation_timeout_seconds", 0.05)
        ids = [
            workspace.prepare("sales", previous["draft_etag"], f"k{i}", None)["id"]
            for i in range(_JOBS)
        ]
        time.sleep(0.1)
        assert read() == ["queued"] * _JOBS
    assert _statuses_until(read, {"ready", "failed"}) == ["ready"] * _JOBS
    assert probe.most_running == 1


def test_reflections_wait_for_the_previous_one(monkeypatch: pytest.MonkeyPatch) -> None:
    suite = _Suite(monkeypatch, "inprocess")
    suite.settings.nl2sql_profile_sync_job_timeout_seconds = 1.0
    probe = _Probe(monkeypatch, suite.sync, "_run_safely")
    with suite.sync._run_lock:
        ids = [suite.start(f"k{i}") for i in range(_JOBS)]
        time.sleep(1.1)
    assert [suite.done(job).status.value for job in ids] == ["succeeded"] * _JOBS
    assert probe.most_running == 1


def test_quality_evaluations_wait_for_the_previous_one(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "nl2sql_quality_evaluation_worker_mode", "inprocess")
    nl2sql = Nl2SqlService(store=MemoryNl2SqlStore())
    service = QualityEvaluationService(
        nl2sql,
        repository=MemoryQualityEvaluationRepository(),
        generation_runner=lambda _question, _profile: "SELECT 1 FROM DUAL",
        judge_runner=_judge,
    )
    probe = _Probe(monkeypatch, service, "run_job")
    profile = _create_sample_profile(nl2sql)
    book = _xlsx([["C1", "件数", "SELECT 1 FROM DUAL"]])

    def read() -> list[str]:
        return [service.get_job(job_id).status.value for job_id in ids]

    with service._run_lock:
        ids = [
            service.submit(
                profile_id=profile.id, repeat_count=1, content=book, filename="c.xlsx"
            ).job_id
            for _ in range(_JOBS)
        ]
        assert read() == ["pending"] * _JOBS
    assert _statuses_until(read, {"completed", "failed"}) == ["completed"] * _JOBS
    assert probe.most_running == 1
