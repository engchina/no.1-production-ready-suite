"""3 製品で共有する実行履歴の一覧（#7353）に、SQL 生成の実行を書く。"""

from __future__ import annotations

import time
from types import SimpleNamespace
from typing import Any

import pytest
from pr_system_settings.run_history.records import (
    InMemoryRunHistoryStore,
    RunHistoryQuery,
    RunRecord,
)
from test_nl2sql_job_runtime import _repository, _request, _wait_terminal, _worker

from app.features.nl2sql.models import JobOrigin, JobStatus
from app.features.nl2sql.service import Nl2SqlService, shared_run_record
from app.security import service as security_service


@pytest.fixture
def shared(monkeypatch: pytest.MonkeyPatch) -> InMemoryRunHistoryStore:
    store = InMemoryRunHistoryStore()
    monkeypatch.setattr(
        security_service, "get_security_service", lambda: SimpleNamespace(run_history=store)
    )
    return store


def _rows(store: InMemoryRunHistoryStore) -> list[RunRecord]:
    return store.search(RunHistoryQuery("", True), limit=100, offset=0).items


def _run(service: Nl2SqlService, **values: Any) -> None:
    before = len(service._history)
    created = service.start_job(_request(), actor_user_uuid="user-1", **values)
    assert _wait_terminal(service, created.job_id).status == JobStatus.DONE
    # プロセスの中の履歴は、保存と共有する一覧への書き込みの後に足される。
    for _ in range(200):
        if len(service._history) > before:
            return
        time.sleep(0.01)
    raise AssertionError("実行履歴の行が残っていない")


def _keep_pending(service: Nl2SqlService, monkeypatch: pytest.MonkeyPatch) -> None:
    """ジョブを実行しない。実行だけを空にすると、差し替えが戻った後に worker が本当に実行する。"""
    monkeypatch.setattr(service, "_dispatch_nl2sql_queue_worker", lambda **_kwargs: False)


def test_screen_and_external_mcp_runs_are_written_but_agent_runs_are_not(
    shared: InMemoryRunHistoryStore,
) -> None:
    service = _worker(_repository())
    _run(service)
    _run(service, origin=JobOrigin(run_source="mcp", api_key_name="キー A"))
    _run(service, origin=JobOrigin(run_source="mcp", agent_run_id="run-1"))
    _run(service, origin=JobOrigin(run_source="evaluation", agent_run_id="run-2"))

    assert len(service._history) == 4
    rows = _rows(shared)
    assert sorted(row.kind for row in rows) == ["mcp", "sql_generation"]
    row = next(row for row in rows if row.kind == "sql_generation")
    item = service._history_by_id(row.run_id)
    assert item is not None
    assert (row.product, row.status, row.executor_user_uuid, row.owner_user_uuid) == (
        "nl2sql",
        "succeeded",
        "user-1",
        None,
    )
    assert (row.question, row.target_name, row.elapsed_ms) == (
        item.question,
        item.profile_name,
        item.elapsed_ms,
    )
    assert row.started_at.isoformat() <= item.created_at


def test_a_failed_execution_is_failed_and_a_deleted_record_leaves_the_list(
    shared: InMemoryRunHistoryStore,
) -> None:
    service = _worker(_repository())
    _run(service)
    item = service._history[-1]
    job = service._jobs[item.job_id]
    failed = shared_run_record(job, item.model_copy(update={"execution_failed": True}))
    assert failed is not None and failed.status == "failed"
    service.delete_feedback_entries([item.id])
    assert _rows(shared) == []


def test_turns_of_the_previous_chat_are_not_written(monkeypatch: pytest.MonkeyPatch) -> None:
    service = _worker(_repository())
    _keep_pending(service, monkeypatch)
    created = service.start_job(_request(), actor_user_uuid="user-1")
    job = service._jobs[created.job_id]
    item = service._unexecuted_job_history_item(job, "cancelled")
    assert shared_run_record(job, item) is not None
    turn = item.model_copy(update={"conversation_owner_user_uuid": "user-1"})
    assert shared_run_record(job, turn) is None


def test_a_cancelled_run_is_written_as_cancelled(
    shared: InMemoryRunHistoryStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = _worker(_repository())
    _keep_pending(service, monkeypatch)
    created = service.start_job(_request(), actor_user_uuid="user-1")
    history = service._unexecuted_job_history_item(
        service._jobs[created.job_id],
        "cancelled",
    )
    service._record_shared_run(service._jobs[created.job_id], history)
    assert [(row.kind, row.status) for row in _rows(shared)] == [("sql_generation", "cancelled")]


def test_a_failure_of_the_shared_list_does_not_lose_the_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable() -> Any:
        raise RuntimeError("ORA-00942")

    monkeypatch.setattr(security_service, "get_security_service", unavailable)
    service = _worker(_repository())
    _run(service)
    assert len(service._history) == 1
