"""業務 Agent の削除の確認（#7699）。"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from edit_version_support import edit_headers, latest_version
from fastapi.testclient import TestClient

from app.features.agent.automations import automation_store
from app.features.agent.runtime import (
    BUILTIN_AGENT_IDS,
    RunCreateRequest,
    RunStatus,
    runtime_repository,
)
from app.main import app

client = TestClient(app)


@pytest.fixture
def agent_id() -> Iterator[str]:
    """公開した業務 Agent（ID は使い回せないので、テストごとに変える）。"""
    value = f"agent-delete-{uuid4().hex[:12]}"
    created = client.post("/api/agents", json={"id": value, "name": "業務 Agent A"})
    assert created.status_code == 200
    published = client.post(f"/api/agents/{value}/publish", json={}, headers=edit_headers(value))
    assert published.status_code == 200
    yield value
    for item in automation_store.list():
        if item.agent_id == value:
            automation_store.delete(item.id)
    for run in runtime_repository.list_runs():
        if run.agent_id == value:
            runtime_repository.cancel_run(run.id)
    with contextlib.suppress(KeyError):
        runtime_repository.delete_agent(value)


def _delete(agent_id: str) -> Any:
    return client.delete(f"/api/agents/{agent_id}")


def _exists(agent_id: str) -> bool:
    return any(agent.id == agent_id for agent in runtime_repository.list_agents())


def test_agent_with_enabled_automation_is_not_deleted(agent_id: str) -> None:
    body = {"agent_id": agent_id, "name": "毎朝の要約", "goal": "要約してください。"}
    created = client.post("/api/automations", json=body)
    assert created.status_code == 200
    automation_path = f"/api/automations/{created.json()['data']['id']}"

    blocked = _delete(agent_id)
    assert blocked.status_code == 409
    assert blocked.json()["error_messages"] == [
        "この業務 Agent は有効な自動実行（毎朝の要約）が使っています。"
        "自動実行を無効にしてから削除してください。"
    ]
    assert _exists(agent_id)

    # 無効な自動実行は動かないので、削除を止めない。
    disabled = client.put(
        automation_path,
        headers=latest_version(client, automation_path),
        json={**body, "enabled": False},
    )
    assert disabled.status_code == 200
    assert _delete(agent_id).status_code == 200
    assert not _exists(agent_id)


@pytest.mark.parametrize(
    "status",
    [
        RunStatus.QUEUED,
        RunStatus.RUNNING,
        RunStatus.WAITING_APPROVAL,
        RunStatus.WAITING_CONFIRMATION,
    ],
)
def test_agent_with_unfinished_run_is_not_deleted(agent_id: str, status: RunStatus) -> None:
    run = runtime_repository.create_builtin_run(RunCreateRequest(agent_id=agent_id, goal="質問"))
    repository: Any = runtime_repository
    repository._runs[run.id].status = status

    blocked = _delete(agent_id)
    assert blocked.status_code == 409
    assert blocked.json()["error_messages"] == [
        "この業務 Agent には終わっていない実行が 1 件あります。"
        "実行が終わるか、取り消してから削除してください。"
    ]
    assert _exists(agent_id)

    runtime_repository.cancel_run(run.id)
    assert _delete(agent_id).status_code == 200
    assert not _exists(agent_id)
    # 実行の記録は残り、同じ ID の新しい業務 Agent には付かない。
    assert runtime_repository.get_run(run.id).agent_id == agent_id
    recreated = client.post("/api/agents", json={"id": agent_id, "name": "業務 Agent B"})
    assert recreated.status_code == 400
    assert recreated.json()["error_messages"] == [
        "この ID は前に使われているため使えません。別の ID にしてください。"
    ]


def test_builtin_agent_is_refused_as_builtin() -> None:
    """組み込みは、使っているものの有無に関わらず消せない（その理由を先に出す）。"""
    agent_id = BUILTIN_AGENT_IDS[1]
    created = client.post(
        "/api/automations",
        json={"agent_id": agent_id, "name": "毎朝の要約", "goal": "要約してください。"},
    )
    assert created.status_code == 200
    try:
        refused = _delete(agent_id)
    finally:
        automation_store.delete(created.json()["data"]["id"])
    assert refused.status_code == 400
    assert refused.json()["error_messages"] == ["組み込みの業務 Agent は削除できません。"]
    assert _exists(agent_id)
