"""業務 Agent の一覧は要約で返し、指示・下書き・版の履歴は編集できる人の詳細の API で返す。"""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from typing import Any

import pytest
from edit_version_support import edit_headers
from pytest import MonkeyPatch
from security_support import (
    ProductionAuth,
    client,
    enable_production_auth,
    login,
    login_configured_admin,
)

from app.features.agent.runtime import runtime_repository
from app.security.permissions import (
    AGENTS_BUILD,
    MENU_AGENTS,
    MENU_AUTOMATIONS,
    MENU_CHAT,
    MENU_EVALUATION,
    MENU_FEEDBACK,
    MENU_HISTORY,
)
from app.security.service import set_security_service

AGENT_ID = "agent-list-summary"
NEW_AGENT_ID = "agent-list-unpublished"

# 一覧の 1 件の項目。足すときは、選ぶ・名前で示す・状態を示す画面に要るかを確かめる。
LIST_FIELDS = {
    "id",
    "name",
    "description",
    "skill_ids",
    "model_id",
    "published_model_id",
    "enabled",
    "source",
    "template_id",
    "output_fields",
    "skill_policy",
    "published_version",
    "latest_version",
    "unpublished_changes",
    "draft_changed",
    "skill_updates",
    "unavailable_skill_ids",
    "owner_user_uuid",
    "created_at",
    "etag",
    "share_request",
}


@pytest.fixture
def auth(monkeypatch: MonkeyPatch) -> Iterator[ProductionAuth]:
    yield enable_production_auth(monkeypatch)
    set_security_service(None)


@pytest.fixture
def admin(auth: ProductionAuth) -> Iterator[dict[str, str]]:
    """公開した後に下書きを変えた業務 Agent と、公開していない業務 Agent を作る。"""
    headers = login_configured_admin()
    created = client.post(
        "/api/agents",
        json={
            "id": AGENT_ID,
            "name": "公開の名前",
            "description": "公開の説明",
            "instructions": "公開の指示",
            "model_id": "public-model",
        },
        headers=headers,
    )
    assert created.status_code == 200, created.text
    for step in range(2):
        published = client.post(
            f"/api/agents/{AGENT_ID}/publish",
            json={"note": f"公開 {step}"},
            headers=edit_headers(AGENT_ID, headers),
        )
        assert published.status_code == 200, published.text
    drafted = client.patch(
        f"/api/agents/{AGENT_ID}",
        json={
            "name": "下書きの名前",
            "description": "下書きの説明",
            "instructions": "下書きの指示",
            "model_id": "draft-model",
            "skill_policy": "latest",
            "output_fields": [{"key": "draft", "label": "下書きの項目"}],
        },
        headers=edit_headers(AGENT_ID, headers),
    )
    assert drafted.status_code == 200, drafted.text
    unpublished = client.post(
        "/api/agents",
        json={"id": NEW_AGENT_ID, "name": "準備中", "description": "準備の説明"},
        headers=headers,
    )
    assert unpublished.status_code == 200, unpublished.text
    try:
        yield headers
    finally:
        for agent_id in (AGENT_ID, NEW_AGENT_ID):
            with contextlib.suppress(KeyError):
                runtime_repository.delete_agent(agent_id)


def _listed(headers: dict[str, str]) -> dict[str, Any]:
    response = client.get("/api/agents", headers=headers)
    assert response.status_code == 200, response.text
    return {item["id"]: item for item in response.json()["data"]["agents"]}


def test_list_is_a_summary_for_editors_too(admin: dict[str, str]) -> None:
    item = _listed(admin)[AGENT_ID]
    assert set(item) == LIST_FIELDS
    # 編集できる人の一覧は下書きの名前・説明・モデルで、公開・編集の版の確認に使う `etag` を持つ。
    assert (item["name"], item["model_id"]) == ("下書きの名前", "draft-model")
    assert (item["published_model_id"], item["published_version"]) == ("public-model", 2)
    assert (item["latest_version"], item["draft_changed"]) == (2, True)
    assert (
        item["etag"]
        == client.get(f"/api/agents/{AGENT_ID}", headers=admin).json()["data"]["agent"]["etag"]
    )


@pytest.mark.parametrize(
    "menu",
    [
        MENU_AGENTS,
        MENU_AUTOMATIONS,
        MENU_CHAT,
        MENU_EVALUATION,
        MENU_FEEDBACK,
        MENU_HISTORY,
        AGENTS_BUILD,
    ],
)
def test_list_for_others_shows_the_published_version(
    auth: ProductionAuth, admin: dict[str, str], menu: str
) -> None:
    auth.user_with_permissions("list-reader", [menu], agent_ids=[AGENT_ID, NEW_AGENT_ID])
    response = client.get("/api/agents", headers=login("list-reader"))
    assert response.status_code == 200, response.text
    assert "下書き" not in response.text
    assert "draft-model" not in response.text
    listed = {item["id"]: item for item in response.json()["data"]["agents"]}
    item = listed[AGENT_ID]
    assert set(item) == LIST_FIELDS
    assert (item["name"], item["description"]) == ("公開の名前", "公開の説明")
    assert (item["model_id"], item["published_model_id"]) == ("public-model", "public-model")
    assert (item["skill_policy"], item["output_fields"]) == ("pinned", [])
    assert (item["published_version"], item["latest_version"]) == (2, 2)
    assert (item["draft_changed"], item["unpublished_changes"]) == (False, False)
    assert (item["etag"], item["share_request"]) == ("", None)
    # 公開した版が無い業務 Agent は、名前と「未公開」だけ。
    unpublished = listed[NEW_AGENT_ID]
    assert (unpublished["name"], unpublished["description"]) == ("準備中", "")
    assert unpublished["published_version"] is None


def test_detail_is_for_those_who_can_edit(auth: ProductionAuth, admin: dict[str, str]) -> None:
    path = f"/api/agents/{AGENT_ID}"
    detail = client.get(path, headers=admin).json()["data"]
    assert detail["agent"]["instructions"] == "下書きの指示"
    assert [item["instructions"] for item in detail["agent"]["versions"]] == ["公開の指示"] * 2
    assert detail["publisher_display_names"][f"{AGENT_ID}:2"] == "システム管理者"
    assert detail["owner_display_name"] == ""

    auth.user_with_permissions("detail-reader", [MENU_AGENTS, MENU_CHAT], agent_ids=[AGENT_ID])
    assert client.get(path, headers=login("detail-reader")).status_code == 403
    # 作成の権限だけの利用者も、組織の業務 Agent の詳細は読まない。割り当ての無いものは 404。
    auth.user_with_permissions("detail-builder", [AGENTS_BUILD], agent_ids=[AGENT_ID])
    builder = login("detail-builder")
    assert client.get(path, headers=builder).status_code == 403
    assert client.get(f"/api/agents/{NEW_AGENT_ID}", headers=builder).status_code == 404


def test_delete_returns_the_same_summary(auth: ProductionAuth, admin: dict[str, str]) -> None:
    auth.user_with_permissions("delete-owner", [AGENTS_BUILD], agent_ids=[AGENT_ID])
    owner = login("delete-owner")
    created = client.post("/api/agents", json={"id": "mine", "name": "自分用"}, headers=owner)
    assert created.status_code == 200, created.text
    deleted = client.delete("/api/agents/mine", headers=owner)
    assert deleted.status_code == 200, deleted.text
    assert "下書き" not in deleted.text
    (item,) = deleted.json()["data"]["agents"]
    assert (item["id"], set(item)) == (AGENT_ID, LIST_FIELDS)


def test_skill_updates_are_for_those_who_can_read_skills(
    auth: ProductionAuth, admin: dict[str, str]
) -> None:
    path = f"/api/agents/{AGENT_ID}/skill-updates"
    auth.user_with_permissions("skill-reader", [MENU_AGENTS], agent_ids=[AGENT_ID])
    assert client.get(path, headers=login("skill-reader")).status_code == 200
    auth.user_with_permissions("chat-reader", [MENU_CHAT], agent_ids=[AGENT_ID])
    assert client.get(path, headers=login("chat-reader")).status_code == 403
