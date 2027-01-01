"""応答が届かなかった質問の送り直しで、質問と回答を二重に作らない（#7603）。"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import uuid4

import pytest
from checkpoint_support import CheckpointTable
from pytest import MonkeyPatch
from security_support import client, login
from test_chat_attachments import Setup, setup

from app.features.agent import router, run_facts_store, runtime_checkpoint_store
from app.features.agent.runtime import (
    AgentProfile,
    AgentRuntimeOracleCheckpointRepository,
    RunCreateRequest,
    RunState,
    runtime_repository,
)

__all__ = ["setup"]


@pytest.fixture
def scheduled(setup: Setup, monkeypatch: MonkeyPatch) -> list[str]:
    """実行を始めた Run の ID。"""
    del setup
    started: list[str] = []
    complete: Any = router._schedule_builtin_run

    def schedule(run: RunState) -> None:
        started.append(run.id)
        complete(run)

    monkeypatch.setattr(router, "_schedule_builtin_run", schedule)
    return started


def _body(setup: Setup, **extra: Any) -> dict[str, Any]:
    return {
        "goal": "今月の件数は？",
        "agent_id": setup.agent_id,
        "client_request_id": str(uuid4()),
        **extra,
    }


def _send(body: dict[str, Any], headers: dict[str, str]) -> dict[str, Any]:
    response = client.post("/api/runs", json=body, headers=headers)
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def _run_ids(setup: Setup) -> list[str]:
    return [run.id for run in runtime_repository.list_runs() if run.agent_id == setup.agent_id]


def test_resend_returns_the_first_run(setup: Setup, scheduled: list[str]) -> None:
    alice = login(setup.alice_login)
    body = _body(setup)
    first, again = _send(body, alice), _send(body, alice)
    assert (again["id"], again["thread_id"]) == (first["id"], first["thread_id"])

    # 続きの質問。届いていた Run が画面に出た後の送り直しは、付ける位置だけが後ろへ動く。
    follow = _body(setup, thread_id=first["thread_id"], parent_run_id=first["id"])
    second = _send(follow, alice)
    moved = _send({**follow, "parent_run_id": second["id"]}, alice)
    assert moved["id"] == second["id"]

    assert scheduled == [first["id"], second["id"]]
    assert sorted(_run_ids(setup)) == sorted(scheduled)


@pytest.mark.parametrize("continued", [False, True])
def test_simultaneous_submissions_create_one_run(
    setup: Setup, scheduled: list[str], monkeypatch: MonkeyPatch, continued: bool
) -> None:
    """1 回目の処理の途中に送り直しが届いても、Run は 1 つ（確かめと作成を同じ lock で行う）。"""
    alice = login(setup.alice_login)
    body = _body(setup)
    if continued:
        body["thread_id"] = _send(_body(setup), alice)["thread_id"]
    before = len(scheduled)
    both = threading.Barrier(2)
    create = runtime_repository.create_builtin_run

    def wait_for_both(*args: Any, **kwargs: Any) -> RunState:
        both.wait(10)  # どちらも、前の Run が無いことを先に確かめた後
        return create(*args, **kwargs)

    monkeypatch.setattr(runtime_repository, "create_builtin_run", wait_for_both)
    with ThreadPoolExecutor(2) as pool:
        runs = list(pool.map(lambda _: _send(body, alice), range(2)))

    assert runs[0]["id"] == runs[1]["id"]
    assert scheduled[before:] == [runs[0]["id"]]


@pytest.mark.parametrize(
    "change",
    [
        {"goal": "先月の件数は？"},
        {"include_personal_documents": False},
        {"client_request_id": str(uuid4())},
        {"client_request_id": None},
    ],
)
def test_changed_submission_is_a_new_question(
    setup: Setup, scheduled: list[str], change: dict[str, Any]
) -> None:
    """内容か送信の ID が違えば、新しい質問として受け付ける。"""
    alice = login(setup.alice_login)
    body = _body(setup)
    first, changed = _send(body, alice), _send({**body, **change}, alice)
    assert changed["id"] != first["id"]
    assert scheduled == [first["id"], changed["id"]]


def test_submission_of_another_user_is_never_returned(setup: Setup, scheduled: list[str]) -> None:
    body = _body(setup)
    first = _send(body, login(setup.alice_login))
    other = _send(body, login(setup.bob_login))
    assert other["id"] != first["id"]
    assert scheduled == [first["id"], other["id"]]


def test_resend_after_the_conversation_was_deleted_is_a_new_question(
    setup: Setup, scheduled: list[str]
) -> None:
    alice = login(setup.alice_login)
    body = _body(setup)
    first = _send(body, alice)
    deleted = client.delete(f"/api/threads/{first['thread_id']}", headers=alice)
    assert deleted.status_code == 200, deleted.text
    again = _send(body, alice)
    assert again["id"] != first["id"]
    assert again["thread_id"]
    assert scheduled == [first["id"], again["id"]]


@pytest.mark.parametrize("continued", [False, True])
@pytest.mark.parametrize("committed", [False, True])
def test_resend_after_a_failed_save_creates_one_usable_run(
    monkeypatch: MonkeyPatch, continued: bool, committed: bool
) -> None:
    """保存の失敗で断った送信の Run は残さない（`committed` は、書けた後に接続が切れた場合）。"""
    table = CheckpointTable()
    repository = AgentRuntimeOracleCheckpointRepository(connect_factory=table.connect)
    repository.create_agent(AgentProfile(id="a7603", name="A", instructions="答える。"))
    thread_id: str | None = None
    kept: list[str] = []
    if continued:
        first = repository.create_builtin_run(RunCreateRequest(goal="最初", agent_id="a7603"))
        thread_id, kept = first.thread_id, [first.id]
    request = RunCreateRequest(
        goal="件数は？", agent_id="a7603", thread_id=thread_id, client_request_id=uuid4()
    )
    write = runtime_checkpoint_store.write_entities
    failures = [RuntimeError("ORA-03113: end-of-file on communication channel")]

    def write_entities(*args: Any, **kwargs: Any) -> None:
        if committed or not failures:
            write(*args, **kwargs)
        if failures:
            raise failures.pop()

    monkeypatch.setattr(runtime_checkpoint_store, "write_entities", write_entities)
    facts: list[str] = []
    monkeypatch.setattr(run_facts_store, "record_run", lambda run, **_extra: facts.append(run.id))
    with pytest.raises(RuntimeError, match="ORA-03113"):
        repository.create_builtin_run(request)

    repository.check_not_submitted(request, None)  # 受け付けた Run は無い
    assert facts == []  # 実行履歴・利用状況にも残さない
    resent = repository.create_builtin_run(request)
    assert facts == [resent.id]
    assert repository.begin_builtin_run(resent.id) is not None
    repository.flush_writes()
    assert sorted(run.id for run in table.snapshot().runs) == sorted([*kept, resent.id])
    assert sorted(run.id for run in repository.list_runs()) == sorted([*kept, resent.id])
