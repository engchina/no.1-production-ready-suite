"""業務 Agent のモデルを、後継のモデルへまとめて切り替える（#7235・D-7235）。"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from typing import Any

import pytest
from pr_system_settings.model import EnterpriseAiConfiguredModel
from pytest import MonkeyPatch
from security_support import client, enable_production_auth, login

from app.features.agent.runtime import AgentProfile, AgentProfilePatch, runtime_repository
from app.security.permissions import MENU_SETTINGS_MODEL
from app.security.service import set_security_service
from app.settings import get_settings

OLD = "model-old-7235"
NEW = "model-new-7235"
REMOVED = "model-removed-7235"
PUBLISHED, EDITED, DRAFT, ORPHAN = (
    "agent-7235-a",
    "agent-7235-b",
    "agent-7235-c",
    "agent-7235-d",
)


@pytest.fixture
def agents(monkeypatch: MonkeyPatch) -> Iterator[None]:
    settings = get_settings()
    monkeypatch.setattr(
        settings,
        "oci_enterprise_ai_models",
        [EnterpriseAiConfiguredModel(model_id=item) for item in (OLD, NEW)],
    )
    monkeypatch.setattr(settings, "oci_enterprise_ai_default_text_model", NEW)
    monkeypatch.setattr(settings, "oci_enterprise_ai_default_vision_model", NEW)
    for agent_id, model_id in (
        (PUBLISHED, OLD),
        (EDITED, OLD),
        (DRAFT, OLD),
        (ORPHAN, REMOVED),
    ):
        body = {"id": agent_id, "name": agent_id, "instructions": "指示", "model_id": OLD}
        assert client.post("/api/agents", json=body).status_code == 200
        runtime_repository.patch_agent(agent_id, AgentProfilePatch(model_id=model_id))
        if agent_id != DRAFT:
            runtime_repository.publish_agent(agent_id)
    runtime_repository.patch_agent(EDITED, AgentProfilePatch(instructions="確認前の指示"))
    yield
    for agent_id in (PUBLISHED, EDITED, DRAFT, ORPHAN):
        with contextlib.suppress(KeyError, ValueError):
            runtime_repository.delete_agent(agent_id)


def _agent(agent_id: str) -> AgentProfile:
    return next(item for item in runtime_repository.list_agents() if item.id == agent_id)


def _usages(**kwargs: Any) -> dict[str, Any]:
    response = client.get("/api/settings/model/usages", params={"model_id": OLD}, **kwargs)
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


def _switch(items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    response = client.post(
        "/api/settings/model/usages/switch",
        json={
            "model_id": OLD,
            "successor_model_id": NEW,
            "items": [{key: item[key] for key in ("kind", "id", "model_id")} for item in items],
        },
    )
    assert response.status_code == 200, response.text
    return {item["id"]: item for item in response.json()["data"]["results"]}


def test_switch_publishes_a_new_version_and_skips_unpublished_changes(agents: None) -> None:
    del agents
    items = _usages()["items"]
    assert {(item["id"], item["registered"], bool(item["blocked_reason"])) for item in items} == {
        (PUBLISHED, True, False),
        (EDITED, True, True),
        (DRAFT, True, True),
        (ORPHAN, False, False),
    }

    results = _switch(items)

    assert {key: item["status"] for key, item in results.items()} == {
        PUBLISHED: "switched",
        ORPHAN: "switched",
        EDITED: "failed",
        DRAFT: "failed",
    }
    assert "公開していない変更" in results[EDITED]["message"]
    for agent_id, old_model in ((PUBLISHED, OLD), (ORPHAN, REMOVED)):
        agent = _agent(agent_id)
        published = agent.published()
        assert published is not None
        assert (agent.model_id, published.model_id, published.version) == (NEW, NEW, 2)
        assert published.note == f"モデルの切り替え（{old_model} → {NEW}）"
        assert agent.has_unpublished_changes() is False
        # 前の版は変えない（不変）。
        assert agent.versions[0].model_id == old_model
    # 確かめていない下書きは公開しない。
    edited = _agent(EDITED)
    assert (edited.model_id, edited.published_version, edited.instructions) == (
        OLD,
        1,
        "確認前の指示",
    )
    assert _agent(DRAFT).published_version is None
    # 切り替えの後に残るのは、手で直す所だけ。
    assert {item["id"] for item in _usages()["items"]} == {EDITED, DRAFT}


def test_draft_and_published_models_are_both_listed(agents: None) -> None:
    """下書きだけを後継に変えて公開していない業務 Agent も、公開中の版の参照として残る。"""
    del agents
    runtime_repository.patch_agent(PUBLISHED, AgentProfilePatch(model_id=NEW))

    [item] = [item for item in _usages()["items"] if item["id"] == PUBLISHED]

    assert item["model_id"] == OLD
    assert item["blocked_reason"]


def test_switch_does_not_bypass_the_evaluation_gate(agents: None, monkeypatch: MonkeyPatch) -> None:
    del agents
    monkeypatch.setattr(get_settings(), "agent_publish_min_pass_rate", 0.8)
    [item] = [item for item in _usages()["items"] if item["id"] == PUBLISHED]

    assert "品質評価" in item["blocked_reason"]
    assert _switch([item])[PUBLISHED]["status"] == "failed"
    assert _agent(PUBLISHED).published_version == 1


def test_names_and_switch_need_agent_management(agents: None, monkeypatch: MonkeyPatch) -> None:
    del agents
    auth = enable_production_auth(monkeypatch)
    try:
        auth.user_with_permissions("settings-only", [MENU_SETTINGS_MODEL])
        data = _usages(headers=login("settings-only"))
        assert (data["items"], data["restricted_labels"]) == ([], ["業務 Agent"])
    finally:
        set_security_service(None)
