"""応答が届かなかった質問の送り直しで、質問と回答を二重に作らない（#7603）。"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import uuid4

import pytest
from pytest import MonkeyPatch
from security_support import client, login
from test_chat_attachments import Setup, setup

from app.features.agent import router
from app.features.agent.runtime import RunState, runtime_repository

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
