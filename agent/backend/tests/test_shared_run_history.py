"""Agent の Run を、3 製品で共有する実行履歴の一覧に書く（#7353）。"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from types import SimpleNamespace

import pytest
from pr_system_settings.run_history.records import (
    InMemoryRunHistoryStore,
    RunHistoryQuery,
    RunRecord,
)

from app.features.agent import run_facts_store, shared_run_history
from app.features.agent.run_facts_store import MemoryRunFactsStore
from app.features.agent.runtime import (
    AgentRuntimeRepository,
    RunCreateRequest,
    RunStatus,
    RunUsage,
)
from app.features.agent.shared_run_history import SharedRunHistorySink, shared_run_record
from app.security import service as security_service

ALICE = "alice-uuid"


@pytest.fixture
def shared(monkeypatch: pytest.MonkeyPatch) -> Iterator[InMemoryRunHistoryStore]:
    store = InMemoryRunHistoryStore()
    monkeypatch.setattr(
        security_service, "get_security_service", lambda: SimpleNamespace(run_history=store)
    )
    run_facts_store.configure(MemoryRunFactsStore(), shared=SharedRunHistorySink())
    yield store
    run_facts_store.reset()


def test_a_failed_write_is_retried_until_the_last_state_is_saved(
    shared: InMemoryRunHistoryStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(run_facts_store, "WRITE_RETRY_SECONDS", 0.01)
    repository = AgentRuntimeRepository()
    runs = [
        repository.create_builtin_run(
            RunCreateRequest(agent_id="default", goal="合成の質問"), created_by_user_uuid=ALICE
        )
        for _ in range(3)
    ]
    assert {row.status for row in _rows(shared, admin=True)} == {"queued"}

    def unavailable(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("DPY-4011: the database closed the connection")

    with monkeypatch.context() as outage:
        outage.setattr(shared, "upsert", unavailable)
        for run in runs:
            repository.complete_builtin_run(run.id, "回答")
        thread_id = runs[0].thread_id
        assert thread_id is not None
        repository.delete_thread(thread_id, user_uuid=ALICE)
        assert not run_facts_store.flush(0.05)
    assert {row.status for row in _rows(shared, admin=True)} == {"succeeded"}
    assert {row.run_id for row in _rows(shared, ALICE, admin=False)} == {run.id for run in runs[1:]}


def _rows(store: InMemoryRunHistoryStore, viewer: str = "", *, admin: bool) -> list[RunRecord]:
    assert run_facts_store.flush()
    return store.search(RunHistoryQuery(viewer, admin), limit=100, offset=0).items


def test_a_chat_run_is_written_and_follows_its_changes(shared: InMemoryRunHistoryStore) -> None:
    repository = AgentRuntimeRepository()
    run = repository.create_builtin_run(
        RunCreateRequest(agent_id="default", goal="合成の質問"),
        created_by_user_uuid=ALICE,
    )
    queued = _rows(shared, ALICE, admin=False)[0]
    assert (queued.product, queued.kind, queued.status) == ("agent", "chat", "queued")
    assert (queued.question, queued.elapsed_ms, queued.total_tokens) == ("合成の質問", None, None)
    assert (queued.executor_user_uuid, queued.owner_user_uuid) == (ALICE, ALICE)

    repository.record_builtin_usage(
        run.id, RunUsage(model="m", requests=1, input_tokens=3, output_tokens=4, total_tokens=7)
    )
    repository.complete_builtin_run(run.id, "回答")
    done = _rows(shared, ALICE, admin=False)[0]
    assert (done.status, done.models, done.total_tokens) == ("succeeded", ("m",), 7)
    assert done.elapsed_ms is not None and done.target_name

    # 会話を消すと、本人の一覧から外れる。system_admin の一覧には残る（D-7300）。
    assert run.thread_id is not None
    repository.delete_thread(run.thread_id, user_uuid=ALICE)
    assert _rows(shared, ALICE, admin=False) == []
    assert [row.run_id for row in _rows(shared, admin=True)] == [run.id]


@pytest.mark.parametrize(
    ("metadata", "kind"),
    [
        ({}, "chat"),
        ({"replayed_from_run_id": "r0"}, "chat"),
        ({"automation_id": "a"}, "automation"),
        ({"source": "mcp"}, "mcp"),
        ({"evaluation_job_id": "e"}, "evaluation"),
    ],
)
def test_kinds(metadata: dict[str, str], kind: str) -> None:
    run = AgentRuntimeRepository().create_builtin_run(
        RunCreateRequest(agent_id="default", goal="q")
    )
    assert shared_run_record(run.model_copy(update={"metadata": metadata})).kind == kind


def test_every_status_has_a_shared_status() -> None:
    run = AgentRuntimeRepository().create_builtin_run(
        RunCreateRequest(agent_id="default", goal="q")
    )
    for status in RunStatus:
        shared_run_record(run.model_copy(update={"status": status}))


def test_runs_before_the_list_was_introduced_are_not_added(
    shared: InMemoryRunHistoryStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    repository = AgentRuntimeRepository()
    old = repository.create_builtin_run(RunCreateRequest(agent_id="default", goal="前の質問"))
    later = old.created_at + timedelta(seconds=1)
    shared._rows.clear()
    monkeypatch.setattr(shared_run_history, "_PROCESS_STARTED_AT", later)
    assert run_facts_store.backfill(repository) == 1
    assert _rows(shared, admin=True) == []

    # 使い始めた後に、この process の外で作られた Run は、起動時に足す。
    shared.upsert([RunRecord("rag", "first", "rag_search", "succeeded", None, old.created_at)])
    run_facts_store.backfill(repository)
    assert {row.run_id for row in _rows(shared, admin=True)} == {"first", old.id}
