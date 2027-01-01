"""利用者がチャットで選んだモデルを、その Run に使う（#7234）。"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from typing import Any

import pytest
from edit_version_support import edit_headers
from pr_system_settings.model import EnterpriseAiConfiguredModel
from pytest import MonkeyPatch
from security_support import client

from app.features.agent.runtime import runtime_repository
from app.settings import get_settings


@pytest.fixture
def agent(monkeypatch: MonkeyPatch) -> Iterator[str]:
    monkeypatch.setattr("app.features.agent.router._schedule_builtin_run", lambda _run: None)
    monkeypatch.setattr(
        get_settings(),
        "oci_enterprise_ai_models",
        [
            EnterpriseAiConfiguredModel(model_id="agent-model"),
            EnterpriseAiConfiguredModel(model_id="chosen", chat_selectable=True),
        ],
    )
    body = {
        "id": "agent-chat-model-7234",
        "name": "Agent A",
        "instructions": "指示",
        "model_id": "agent-model",
    }
    assert client.post("/api/agents", json=body).status_code == 200
    assert (
        client.post(
            f"/api/agents/{body['id']}/publish", json={}, headers=edit_headers(body["id"])
        ).status_code
        == 200
    )
    yield body["id"]
    repository: Any = runtime_repository
    with repository._lock:
        for run in [item for item in repository._runs.values() if item.agent_id == body["id"]]:
            repository._runs.pop(run.id)
    with contextlib.suppress(KeyError, ValueError):
        runtime_repository.delete_agent(body["id"])


@pytest.mark.parametrize(
    ("extra", "expected"),
    [
        ({"model_id": "chosen"}, "chosen"),
        ({}, "agent-model"),
        # 検査していない metadata の値は使わない。
        ({"metadata": {"chat_model_id": "chosen"}}, "agent-model"),
    ],
)
def test_run_uses_the_selected_model(agent: str, extra: dict[str, object], expected: str) -> None:
    created = client.post("/api/runs", json={"goal": "質問", "agent_id": agent, **extra})
    assert created.status_code == 200, created.text
    started = runtime_repository.begin_builtin_run(created.json()["data"]["id"])
    assert started is not None
    assert started[1].model_id == expected


@pytest.mark.parametrize("model_id", ["agent-model", "removed"])
def test_a_model_that_cannot_be_selected_creates_no_run(agent: str, model_id: str) -> None:
    response = client.post(
        "/api/runs", json={"goal": "質問", "agent_id": agent, "model_id": model_id}
    )
    assert response.status_code == 422
    assert model_id in response.text
    assert client.get("/api/threads", params={"agent_id": agent}).json()["data"]["items"] == []


@pytest.mark.parametrize(
    ("extra", "off"),
    [
        ({"include_personal_documents": False}, True),
        ({}, False),
        # 検査していない metadata の値は使わない（#7352）。
        ({"metadata": {"personal_documents_off": True}}, False),
    ],
)
def test_run_and_its_replay_keep_personal_documents_off(
    agent: str, extra: dict[str, object], off: bool
) -> None:
    created = client.post("/api/runs", json={"goal": "質問", "agent_id": agent, **extra}).json()
    replayed = client.post(f"/api/runs/{created['data']['id']}/replay")
    assert replayed.status_code == 200, replayed.text
    for run in (created["data"], replayed.json()["data"]):
        assert bool(run["metadata"].get("personal_documents_off")) is off


def test_chat_models_lists_only_selectable_models(agent: str) -> None:
    data = client.get("/api/chat-models").json()["data"]
    assert data == [{"model_id": "chosen", "display_name": "chosen"}]


@pytest.mark.parametrize(
    ("agent_model", "names"),
    [
        ("agent-model", {"": "既定のモデル", "agent-model": "Agent のモデル"}),
        # 未設定なら既定のテキストモデル。
        ("", {"": "既定のモデル"}),
        # 登録に無いモデルの名前は返さない。
        ("removed", {"": "既定のモデル"}),
    ],
)
def test_agent_list_names_the_model_a_run_uses(
    agent: str, monkeypatch: MonkeyPatch, agent_model: str, names: dict[str, str]
) -> None:
    """D-7234 の「既定」の名前（#7432）。公開中の版のモデルで、実行の決め方と同じ。"""
    settings = get_settings()
    monkeypatch.setattr(
        settings,
        "oci_enterprise_ai_models",
        [
            EnterpriseAiConfiguredModel(model_id="agent-model", display_name="Agent のモデル"),
            EnterpriseAiConfiguredModel(model_id="text", display_name="既定のモデル"),
            EnterpriseAiConfiguredModel(model_id="draft-model", display_name="下書きのモデル"),
        ],
    )
    monkeypatch.setattr(settings, "oci_enterprise_ai_default_text_model", "text")
    for model_id in (agent_model, "draft-model"):
        body = {"name": "Agent A", "instructions": "指示", "model_id": model_id}
        assert (
            client.patch(f"/api/agents/{agent}", json=body, headers=edit_headers(agent)).status_code
            == 200
        )
        if model_id == agent_model:
            published = client.post(
                f"/api/agents/{agent}/publish", json={}, headers=edit_headers(agent)
            )
            assert published.status_code == 200, published.text

    data = client.get("/api/agents").json()["data"]
    listed = next(item for item in data["agents"] if item["id"] == agent)
    version = next(
        item for item in listed["versions"] if item["version"] == listed["published_version"]
    )
    assert version["model_id"] == agent_model
    # 下書きのモデルの名前は「試す」で使う。
    assert data["model_display_names"] == {**names, "draft-model": "下書きのモデル"}

    created = client.post("/api/runs", json={"goal": "質問", "agent_id": agent})
    assert created.status_code == 200, created.text
    started = runtime_repository.begin_builtin_run(created.json()["data"]["id"])
    assert started is not None
    assert started[1].model_id == version["model_id"]
