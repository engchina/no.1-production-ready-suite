"""意味層の公開から評価 worker、別接続の履歴まで実 Oracle で検証する。"""

from __future__ import annotations

import os
from collections.abc import Iterator, Mapping, Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
import test_nl2sql_quality_evaluation_ontology as sample

from app.features.nl2sql import ontology_router
from app.features.nl2sql.models import Nl2SqlEngine
from app.features.nl2sql.ontology_build import OntologyBuildService
from app.features.nl2sql.ontology_markdown_workspace import (
    MarkdownConfirmRequest,
    MarkdownOntologyWorkspace,
)
from app.features.nl2sql.ontology_store import _SPECS, OntologyCollection, OracleOntologyStore
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationJobRecord,
    QualityEvaluationStatus,
)
from app.features.nl2sql.quality_evaluation_service import QualityEvaluationService
from app.features.nl2sql.quality_evaluation_store import (
    STALE_JOB_MESSAGE,
    OracleQualityEvaluationRepository,
)
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)


class _Store(OracleOntologyStore):
    """この検査が実際に新規作成した行だけを逆順に破棄する。"""

    cleanup: ExitStack

    def _track(self, collection: OntologyCollection, row: dict[str, Any]) -> None:
        keys = {key: row[key] for key in _SPECS[collection].key_fields}
        self.cleanup.callback(self.delete_documents, collection, keys)

    def save_document(
        self, collection: OntologyCollection, document: Any, *, expected_etag: str | None = None
    ) -> dict[str, Any]:
        row = super().save_document(collection, document, expected_etag=expected_etag)
        if expected_etag is None:
            self._track(collection, row)
        return row

    def save_documents_atomic(
        self,
        collection: OntologyCollection,
        documents: Sequence[tuple[Mapping[str, Any], str | None]],
    ) -> list[dict[str, Any]]:
        rows = super().save_documents_atomic(collection, documents)
        for row, (_, etag) in zip(rows, documents, strict=True):
            if etag is None:
                self._track(collection, row)
        return rows


@dataclass
class _Scenario:
    profile: str
    runtime: ontology_router.OntologyApiRuntime
    service: QualityEvaluationService
    history: OracleQualityEvaluationRepository
    calls: list[dict[str, Any]]
    cleanup: ExitStack

    def draft(self, label: str) -> str:
        builder = OntologyBuildService(self.runtime)
        job = builder.run_persisted(builder.start(self.profile, business_text=label).id)
        assert job.status == "succeeded", job.error_message_ja
        return job.draft_etag

    def publish(self, label: str) -> str:
        etag = self.draft(label)
        workspace = MarkdownOntologyWorkspace(self.runtime)
        prep = workspace.prepare(self.profile, etag, uuid4().hex, None)
        workspace.run_preparation(self.profile, prep["id"])
        check = workspace.preparation(self.profile, prep["id"])
        assert check["status"] == "ready", check
        request = MarkdownConfirmRequest(
            preparation_id=prep["id"],
            draft_etag=etag,
            expected_head=check["expected_head"],
            confirmed=True,
        )
        return workspace.publish(self.profile, request, uuid4().hex, None).revision_id

    def submit(
        self, *, use: bool = True, engines: list[Nl2SqlEngine] | None = None, repeat: int = 1
    ) -> str:
        record = self.service.submit(
            profile_id=self.profile,
            engines=engines or [Nl2SqlEngine.SELECT_AI],
            repeat_count=repeat,
            content=sample._xlsx([["A", "合成の質問", "SELECT 1 FROM dual"]]),
            filename="synthetic.xlsx",
            use_ontology_context=use,
        )
        self.cleanup.callback(self.history.delete_job, record.job_id)
        return record.job_id

    def run(self, job_id: str) -> QualityEvaluationJobRecord:
        self.service.run_job(job_id=job_id)
        job = self.history.get_job(job_id)
        assert job and job.status == QualityEvaluationStatus.COMPLETED, job
        return job


@pytest.fixture
def scenario(
    live_catalog_adapter: OracleNl2SqlAdapter,
    monkeypatch: pytest.MonkeyPatch,
    local_ontology_ranking: None,
) -> Iterator[_Scenario]:
    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_quality_evaluation_worker_mode", "external")
    monkeypatch.setattr(settings, "nl2sql_ontology_worker_mode", "external")
    monkeypatch.setattr(settings, "nl2sql_feedback_embedding_enabled", False)
    profile = str(uuid4())
    monkeypatch.setattr(sample, "_PROFILE_ID", profile)
    nl2sql, calls = sample._nl2sql(monkeypatch)
    monkeypatch.setattr(
        nl2sql, "_enterprise_ai_client", SimpleNamespace(is_configured=lambda: False)
    )
    connect = live_catalog_adapter.state_connection
    with ExitStack() as cleanup:
        store = _Store(connection_factory=connect)
        store.cleanup = cleanup
        runtime = ontology_router.OntologyApiRuntime(legacy_service=nl2sql, store=store)
        monkeypatch.setattr(ontology_router, "ontology_runtime", runtime)
        activity = OracleQualityEvaluationRepository(connection_factory=connect)
        history = OracleQualityEvaluationRepository(connection_factory=connect)
        service = QualityEvaluationService(nl2sql, repository=activity, judge_runner=sample._judge)
        yield _Scenario(profile, runtime, service, history, calls, cleanup)


def test_publish_then_evaluate(scenario: _Scenario) -> None:
    release = scenario.publish("合成の初版")
    job = scenario.run(scenario.submit())
    assert job.ontology_release_id == release
    assert "合成の初版" in scenario.calls[0]["ontology_context"]


def _pin(scenario: _Scenario) -> QualityEvaluationJobRecord:
    job_id = scenario.submit()
    claimed = scenario.history.claim_job(job_id=job_id, worker_id=uuid4().hex, lease_seconds=300)
    assert claimed
    pinned = scenario.service._pin_ontology_release(claimed)
    assert pinned
    return pinned


def _expire(scenario: _Scenario, job: QualityEvaluationJobRecord) -> None:
    _expire_at(scenario, job, datetime.now(UTC) - timedelta(seconds=1))


def _expire_at(scenario: _Scenario, job: QualityEvaluationJobRecord, at: datetime) -> None:
    scenario.history.save_job(job.model_copy(update={"lease_expires_at": at.isoformat()}))


def test_two_publications_keep_original_evaluation(scenario: _Scenario) -> None:
    original = scenario.publish("初版の説明")
    first = scenario.run(scenario.submit())
    rows = scenario.history.all_results(first.job_id)
    updated = scenario.publish("改訂後の説明")
    second = scenario.run(scenario.submit())
    assert original != updated and second.ontology_release_id == updated
    assert first.ontology_release_id == original
    assert first.ontology_display_version and second.ontology_display_version
    assert second.ontology_display_version > first.ontology_display_version
    assert "初版の説明" in scenario.calls[0]["ontology_context"]
    assert "改訂後の説明" in scenario.calls[1]["ontology_context"]
    assert scenario.history.get_job(first.job_id) == first
    assert rows and scenario.history.all_results(first.job_id) == rows


def test_pending_job_pins_at_execution(scenario: _Scenario) -> None:
    scenario.publish("投入時の版")
    pending = scenario.submit()
    latest = scenario.publish("実行時の版")
    assert scenario.run(pending).ontology_release_id == latest
    assert "実行時の版" in scenario.calls[0]["ontology_context"]


def test_reclaimed_job_uses_original_publication(scenario: _Scenario) -> None:
    original = scenario.publish("引き継ぐ版")
    pinned = _pin(scenario)
    assert pinned.ontology_release_id == original
    scenario.publish("次の版")
    _expire(scenario, pinned)
    result = scenario.run(pinned.job_id)
    assert result.attempt_no == pinned.attempt_no + 1
    assert result.ontology_release_id == original
    assert "引き継ぐ版" in scenario.calls[0]["ontology_context"]
    assert "次の版" not in scenario.calls[0]["ontology_context"]


def test_abandoned_job_is_interrupted_without_running(scenario: _Scenario) -> None:
    """lease が切れて 24 時間を過ぎた job は、試行を始めずに中断とする（#7363）。"""
    scenario.publish("合成の版")
    abandoned = _pin(scenario)
    _expire_at(scenario, abandoned, datetime(2001, 1, 1, tzinfo=UTC))

    # 同じ schema のほかの job を取らないよう、job を指定して取得する。
    scenario.service.run_job(job_id=abandoned.job_id)

    stopped = scenario.history.get_job(abandoned.job_id)
    assert stopped and stopped.status == QualityEvaluationStatus.FAILED
    assert stopped.error_message == STALE_JOB_MESSAGE
    assert stopped.lease_expires_at is None and stopped.finished_at
    assert stopped.attempt_no == abandoned.attempt_no
    assert scenario.calls == [] and scenario.history.all_results(abandoned.job_id) == []


def test_draft_alone_is_not_generation_input(scenario: _Scenario) -> None:
    scenario.draft("公開前の説明")
    result = scenario.run(scenario.submit())
    assert result.ontology_release_id == "" and result.ontology_display_version is None
    assert scenario.calls[0]["ontology_context"] is None


def test_ready_but_unconfirmed_changes_are_excluded(scenario: _Scenario) -> None:
    original = scenario.publish("確定した説明")
    etag = scenario.draft("未確認の下書き")
    workspace = MarkdownOntologyWorkspace(scenario.runtime)
    prep = workspace.prepare(scenario.profile, etag, uuid4().hex, None)
    workspace.run_preparation(scenario.profile, prep["id"])
    assert workspace.preparation(scenario.profile, prep["id"])["status"] == "ready"
    assert scenario.run(scenario.submit()).ontology_release_id == original
    context = scenario.calls[0]["ontology_context"]
    assert "確定した説明" in context and "未確認の下書き" not in context


def test_disabled_context_remains_off_with_published_profile(scenario: _Scenario) -> None:
    scenario.publish("対象外の説明")
    job = scenario.run(scenario.submit(use=False))
    assert job.use_ontology_context is False
    assert job.ontology_release_id == "" and job.ontology_display_version is None
    assert scenario.calls[0]["ontology_context"] is None


def test_legacy_job_stays_without_release(scenario: _Scenario) -> None:
    job_id = scenario.submit()
    sample._legacy_record(scenario.service, job_id)
    scenario.publish("後から公開")
    job = scenario.run(job_id)
    assert job.use_ontology_context is None and job.ontology_release_id == ""
    assert scenario.calls[0]["ontology_context"] is None


def test_empty_pin_survives_worker_restart_after_publication(scenario: _Scenario) -> None:
    pinned = _pin(scenario)
    assert pinned.ontology_release_id == ""
    scenario.publish("停止中に初公開")
    _expire(scenario, pinned)
    job = scenario.run(pinned.job_id)
    assert job.attempt_no == pinned.attempt_no + 1
    assert job.ontology_release_id == "" and scenario.calls[0]["ontology_context"] is None


def test_all_engines_and_repeats_share_publication(scenario: _Scenario) -> None:
    release = scenario.publish("共通の説明")
    job = scenario.run(scenario.submit(engines=sample._ENGINES, repeat=2))
    assert job.ontology_release_id == release and job.completed_attempts == 6
    assert len(scenario.calls) == 6
    assert {call["engine"] for call in scenario.calls} == set(sample._ENGINES)
    context = scenario.calls[0]["ontology_context"]
    assert "共通の説明" in context
    assert all(call["ontology_context"] == context for call in scenario.calls)
    assert {
        (row.engine, row.repetition_no) for row in scenario.history.all_results(job.job_id)
    } == {(engine, n) for engine in sample._ENGINES for n in (1, 2)}


def test_business_scope_change_blocks_stale_publication(scenario: _Scenario) -> None:
    release = scenario.publish("公開時の範囲")
    pinned = _pin(scenario)
    scenario.runtime.legacy_service.update_profile(
        scenario.profile,
        lambda profile: profile.model_copy(update={"allowed_tables": ["DEPARTMENT"]}),
    )
    _expire(scenario, pinned)
    scenario.service.run_job(job_id=pinned.job_id)
    job = scenario.history.get_job(pinned.job_id)
    assert job and job.status == QualityEvaluationStatus.COMPLETED_WITH_ERRORS
    assert job.ontology_release_id == release and not scenario.calls
    assert scenario.history.all_results(job.job_id)[0].generation_error


def test_cosmetic_profile_change_keeps_release_valid(scenario: _Scenario) -> None:
    release = scenario.publish("継続利用")
    scenario.runtime.legacy_service.update_profile(
        scenario.profile,
        lambda profile: profile.model_copy(update={"description": "合成の説明変更"}),
    )
    assert scenario.run(scenario.submit()).ontology_release_id == release
    assert "継続利用" in scenario.calls[0]["ontology_context"]


def test_cancel_before_claim_does_not_measure_later_release(scenario: _Scenario) -> None:
    job_id = scenario.submit()
    scenario.service.cancel_job(job_id)
    scenario.publish("中止後に公開")
    scenario.service.run_job(job_id=job_id)
    job = scenario.history.get_job(job_id)
    assert job and job.status == QualityEvaluationStatus.CANCELLED
    assert job.ontology_release_id is None and not scenario.calls
    assert not scenario.history.all_results(job_id)


def test_restarted_runtime_reads_persisted_snapshot(
    scenario: _Scenario, live_catalog_adapter: OracleNl2SqlAdapter, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = scenario.publish("再起動の前に公開")
    store = OracleOntologyStore(connection_factory=live_catalog_adapter.state_connection)
    runtime = ontology_router.OntologyApiRuntime(
        legacy_service=scenario.runtime.legacy_service, store=store
    )
    monkeypatch.setattr(ontology_router, "ontology_runtime", runtime)
    assert scenario.run(scenario.submit()).ontology_release_id == release
    assert "再起動の前に公開" in scenario.calls[0]["ontology_context"]


def test_completed_evaluation_is_not_rerun_after_publication(scenario: _Scenario) -> None:
    job = scenario.run(scenario.submit())
    assert job.ontology_release_id == ""
    scenario.publish("完了後に公開")
    assert scenario.run(job.job_id) == job
    assert len(scenario.calls) == 1 and len(scenario.history.all_results(job.job_id)) == 1
