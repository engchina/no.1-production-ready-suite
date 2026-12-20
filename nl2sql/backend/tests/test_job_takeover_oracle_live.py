"""実 Oracle に保存した SQL ジョブを引き継ぎ、古い実行から結果と履歴を守る。"""

from __future__ import annotations

import multiprocessing
import os
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from multiprocessing.connection import Connection
from typing import Any
from uuid import uuid4

import pytest
from test_nl2sql_job_runtime import _repository, _request, _worker

from app.features.nl2sql import incremental_store
from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import HistoryItem, JobStatus, Nl2SqlProfile
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.service import (
    JOB_CANCELLED_ERROR_CODE,
    JobExecutionLost,
    Nl2SqlService,
    StoredJob,
)
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)


def _service(repo: OracleIncrementalNl2SqlRepository) -> Nl2SqlService:
    # カタログとモデルは合成のまま。ジョブ、履歴、プロファイルの保存・取得だけ実 DB に向ける。
    memory = _repository()
    worker = _worker(memory)
    for name in ("get_catalog_head", "get_schema_object", "load_catalog", "search_schema_objects"):
        setattr(repo, name, getattr(memory, name))
    worker._incremental_repository = repo
    return worker


@dataclass
class Case:
    repo: OracleIncrementalNl2SqlRepository
    profile: str
    key: str

    def read(self) -> dict[str, Any]:
        doc = self.repo.get_document("jobs", self.key)
        assert doc is not None
        return doc

    def history(self) -> list[dict[str, Any]]:
        return self.repo.list_documents("history", profile_id=self.profile, limit=10)

    def claim(self, worker_id: str = "old") -> tuple[Nl2SqlService, StoredJob]:
        worker = _service(self.repo)
        job = worker._claim_nl2sql_job(worker_id=worker_id, job_id=self.key)
        assert job is not None
        return worker, job

    def expire(self) -> None:
        self.repo.patch_document("jobs", self.key, {"lease_expires_at": "2000-01-01T00:00:00Z"})

    def finish(self) -> dict[str, Any]:
        assert _service(self.repo).run_next_nl2sql_job(worker_id="new", job_id=self.key)
        saved = self.read()
        assert saved["status"] == "done", saved.get("error_message")
        [history] = self.history()
        assert history["id"] == saved["result"]["history_id"] and history["job_id"] == self.key
        return saved


@pytest.fixture
def case(
    live_catalog_adapter: OracleNl2SqlAdapter, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Case]:
    monkeypatch.setattr(get_settings(), "nl2sql_job_worker_mode", "external")
    repo = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    profile = uuid4().hex
    saved = repo.save_profile(
        Nl2SqlProfile(id=profile, name=profile, allowed_tables=["APP.ORDERS"]), expected_etag=None
    )
    try:
        job = _service(repo).start_job(_request().model_copy(update={"profile_id": profile}))
        yield Case(repo, profile, job.job_id)
    finally:
        for doc in repo.list_documents("jobs", profile_id=profile, limit=20):
            repo.delete_document("job_cancel_requests", doc["job_id"])
            repo.delete_document("jobs", doc["job_id"])
        for row in repo.list_documents("history", profile_id=profile, limit=20):
            repo.delete_document("history", row["id"])
        repo.delete_profile(profile, expected_etag=saved.etag)


def _delayed_worker(channel: Connection, key: str, user: str, pause: str) -> None:
    settings = get_settings()
    settings.oracle_user = user
    settings.nl2sql_job_worker_mode = "external"
    repo = OracleIncrementalNl2SqlRepository(
        connection_factory=OracleNl2SqlAdapter(settings).state_connection
    )
    worker = _service(repo)
    generate, execute, persist = (
        worker._generate_selected_engine,
        worker.execute_sql,
        worker._persist_job_snapshot,
    )
    executions = 0

    def barrier() -> None:
        channel.send("paused")
        assert channel.poll(90) and channel.recv() == "resume"

    def delay(**kwargs: Any) -> Any:
        if pause != "commit":
            barrier()
            if pause == "failure":
                raise RuntimeError("旧実行の生成エラー")
        return generate(**kwargs)

    def count(*args: Any, **kwargs: Any) -> Any:
        nonlocal executions
        executions += 1
        return execute(*args, **kwargs)

    def commit(snapshot: StoredJob, history: HistoryItem | None = None, **kwargs: Any) -> None:
        if history is not None and pause == "commit":
            assert snapshot.status == JobStatus.DONE
            barrier()
        persist(snapshot, history, **kwargs)

    with channel, pytest.MonkeyPatch.context() as patch:
        patch.setattr(worker, "_generate_selected_engine", delay)
        patch.setattr(worker, "execute_sql", count)
        patch.setattr(worker, "_persist_job_snapshot", commit)
        assert worker.run_next_nl2sql_job(job_id=key, worker_id="old")
        channel.send(executions)


@contextmanager
def _paused(case: Case, pause: str) -> Iterator[None]:
    # 接続プールを共有しないよう spawn を使い、生成中または最終保存直前で交代する。
    ctx = multiprocessing.get_context("spawn")
    parent, child = ctx.Pipe()
    process = ctx.Process(
        target=_delayed_worker, args=(child, case.key, get_settings().oracle_user, pause)
    )
    process.start()
    child.close()
    try:
        assert parent.poll(90) and parent.recv() == "paused"
        assert case.read()["worker_id"] == "old"
        yield
        if pause == "exit":
            # 生成中に旧プロセスを終了し、後続の worker だけで復旧する。
            process.terminate()
            process.join(15)
            assert process.exitcode is not None and process.exitcode != 0
            return
        parent.send("resume")
        assert parent.poll(90) and parent.recv() == int(pause == "commit")
        process.join(30)
        assert process.exitcode == 0
    finally:
        parent.close()
        if process.is_alive():
            process.kill()
            process.join(15)
        process.close()


def test_restart_after_worker_exit(case: Case) -> None:
    with _paused(case, "exit"):
        assert not case.history()
    case.expire()
    assert case.finish()["attempt"] == 2
    restarted = _service(case.repo)
    assert not restarted.run_next_nl2sql_job(job_id=case.key)
    follow_up = restarted.start_job(_request().model_copy(update={"profile_id": case.profile}))
    assert restarted.run_next_nl2sql_job(job_id=follow_up.job_id)
    rows = case.history()
    assert len(rows) == 2 and {row["job_id"] for row in rows} == {case.key, follow_up.job_id}


def _takeover(case: Case, pause: str) -> None:
    with _paused(case, pause):
        case.expire()
        saved = case.finish()
        assert saved["attempt"] == 2
        history = case.history()
    # 旧 worker の終了後、プール外の新しい接続からも同じ結果を読める。
    independent = OracleIncrementalNl2SqlRepository(
        connection_factory=OracleNl2SqlAdapter(get_settings()).connection
    )
    fresh = replace(case, repo=independent)
    assert fresh.read() == saved and fresh.history() == history


def test_delayed_generation_does_not_execute_sql(case: Case) -> None:
    _takeover(case, "generate")


def test_delayed_error_does_not_replace_success(case: Case) -> None:
    _takeover(case, "failure")


def test_takeover_between_last_check_and_commit(case: Case) -> None:
    _takeover(case, "commit")


def test_healthy_worker_keeps_lease_and_progress(case: Case) -> None:
    worker, _ = case.claim()
    worker._transition_job_steps(case.key, running_stage="prepare_context")
    before = case.read()
    assert not _service(case.repo).run_next_nl2sql_job(worker_id="new", job_id=case.key)
    assert worker._heartbeat_job(case.key, ("old", 1))
    after = case.read()
    assert after["steps"] == before["steps"]
    assert after["worker_id"] == "old" and after["attempt"] == 1
    assert after["heartbeat_at"] != before["heartbeat_at"]


def test_expired_worker_cannot_renew_without_successor(case: Case) -> None:
    worker, _ = case.claim()
    case.expire()
    before = case.read()
    assert not worker._heartbeat_job(case.key, ("old", 1))
    assert case.read() == before
    with pytest.raises(JobExecutionLost):
        worker._assert_job_execution(case.key)


def test_reused_worker_name_cannot_recover_old_attempt(case: Case) -> None:
    first, _ = case.claim()
    case.expire()
    current, job = case.claim()
    assert job.attempt == 2
    assert not first._heartbeat_job(case.key, ("old", 1))
    assert current._heartbeat_job(case.key, ("old", 2))
    before = case.read()
    with pytest.raises(JobExecutionLost):
        first._transition_job_steps(case.key, running_stage="prepare_context")
    assert case.read() == before


def test_previous_failure_cannot_close_new_attempt(case: Case) -> None:
    old, job = case.claim()
    case.expire()
    case.claim("new")
    before = case.read()
    with pytest.raises(JobExecutionLost):
        old._persist_job_snapshot(
            replace(job, status=JobStatus.ERROR, worker_id="", lease_expires_at=None)
        )
    assert case.read() == before and not case.history()


def test_reclaim_discards_old_steps(case: Case, monkeypatch: pytest.MonkeyPatch) -> None:
    old, _ = case.claim()
    old._transition_job_steps(case.key, running_stage="prepare_context")
    old._transition_job_steps(
        case.key, completed_stage="prepare_context", running_stage="generate_sql"
    )
    old._transition_job_steps(
        case.key, completed_stage="generate_sql", running_stage="safety_check"
    )
    assert case.read()["steps"][2]["status"] == "running"
    case.expire()
    new = _service(case.repo)
    seen = []
    generate = new._generate_selected_engine

    def observe(**kwargs: Any) -> Any:
        seen.append([step["status"] for step in case.read()["steps"]])
        return generate(**kwargs)

    monkeypatch.setattr(new, "_generate_selected_engine", observe)
    assert new.run_next_nl2sql_job(job_id=case.key)
    assert seen == [["done", "running", "pending", "pending", "pending"]]
    assert case.read()["status"] == "done"


def test_row_lock_skips_uncommitted_claim(
    case: Case, live_catalog_adapter: OracleNl2SqlAdapter
) -> None:
    with live_catalog_adapter.state_connection() as conn, conn.cursor() as cursor:
        cursor.execute(
            "SELECT ENTITY_ID FROM NL2SQL_STATE_DOCUMENTS "
            "WHERE COLLECTION='jobs' AND ENTITY_ID=:id FOR UPDATE",
            id=case.key,
        )
        assert cursor.fetchone()
        assert not _service(case.repo).run_next_nl2sql_job(job_id=case.key)
        conn.rollback()
    assert case.finish()["attempt"] == 1


def test_stale_observer_reads_new_result(case: Case) -> None:
    old, _ = case.claim()
    case.expire()
    saved = case.finish()
    view = old.get_job(case.key)
    assert view is not None and view.status == JobStatus.DONE
    assert view.result and view.result.history_id == saved["result"]["history_id"]


def test_cancel_survives_reclaim_and_preserves_first_actor(case: Case) -> None:
    case.claim()
    first = _service(case.repo).cancel_job(
        case.key,
        actor_user_uuid="first",
        actor_can_manage=True,
        via={"via": "mcp", "agent_run_id": "r1"},
    )
    assert first and not first.already_requested
    case.expire()
    second = _service(case.repo).cancel_job(
        case.key, actor_user_uuid="second", actor_can_manage=True
    )
    assert second and second.already_requested
    assert _service(case.repo).run_next_nl2sql_job(job_id=case.key)
    assert case.read()["error_code"] == JOB_CANCELLED_ERROR_CODE
    [history] = case.history()
    assert history["run_status"] == "cancelled" and not history["generated_sql"]
    assert (
        history["cancelled_by_user_uuid"],
        history["cancel_via"],
        history["cancel_agent_run_id"],
    ) == ("first", "mcp", "r1")


def test_late_cancel_does_not_create_request(case: Case) -> None:
    saved = case.finish()
    outcome = _service(case.repo).cancel_job(case.key, actor_can_manage=True)
    assert outcome and outcome.job.status == JobStatus.DONE
    assert case.repo.get_document("job_cancel_requests", case.key) is None
    assert case.read() == saved and len(case.history()) == 1


def test_history_failure_rolls_back_completion_and_allows_retry(case: Case) -> None:
    write = incremental_store._write_state_document
    attempted = []

    def fail(cursor: Any, collection: str, identity: str, *args: Any) -> None:
        write(cursor, collection, identity, *args)
        if collection == "history":
            attempted.append(identity)
            raise OSError("履歴の保存中断")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(incremental_store, "_write_state_document", fail)
        assert _service(case.repo).run_next_nl2sql_job(job_id=case.key)
    assert attempted and not case.history()
    assert case.read()["status"] == "running"
    case.expire()
    assert case.finish()["attempt"] == 2


def test_lost_ack_after_commit_does_not_duplicate_history(case: Case) -> None:
    patch_document = case.repo.patch_document_if_current
    committed = []

    def lost(*args: Any, **kwargs: Any) -> dict[str, Any] | None:
        result = patch_document(*args, **kwargs)
        if kwargs.get("status") == "done" and result:
            committed.append(result["result"]["history_id"])
            raise OSError("保存応答の中断")
        return result

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(case.repo, "patch_document_if_current", lost)
        assert _service(case.repo).run_next_nl2sql_job(job_id=case.key)
    assert case.read()["status"] == "done"
    assert not _service(case.repo).run_next_nl2sql_job(job_id=case.key)
    [history] = case.history()
    assert committed == [history["id"]] == [case.read()["result"]["history_id"]]
