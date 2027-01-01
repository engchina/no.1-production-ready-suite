"""編集を始めた後にほかの人が保存していたら、上書きせずに断る（D-7584、#7588）。"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from edit_version_support import latest_version
from security_support import client

from app.features.agent import control_plane_store
from app.features.agent.config import runtime_config_store
from app.features.agent.control_plane_store import ControlPlaneStoreError

PROJECT = "ocid1.generativeaiproject.oc1..synthetic"
SKILL = {"id": "conflict-skill", "name": "スキル A", "instructions": "手順"}
CONNECTION = {"server_id": "conflict7588", "base_url": "https://a.example.test/mcp"}
AUTOMATION = {"agent_id": "default", "name": "自動実行 A", "goal": "要約する"}
EVALUATION_SET = {
    "agent_id": "default",
    "name": "評価セット A",
    "cases": [{"question": "質問 1", "expected": "要点"}],
}
SANDBOX = {"enabled": False, "project_ocid": PROJECT, "region": "us-chicago-1"}

# (作る API と内容, 保存の method と URL, 最初の人の保存, 後の人の保存)
CASES: dict[str, tuple[tuple[str, dict[str, Any]] | None, str, str, Any, Any]] = {
    "skill": (
        ("/api/skills", SKILL),
        "PATCH",
        "/api/skills/conflict-skill",
        {"name": "スキル B"},
        {"description": "説明"},
    ),
    "mcp": (
        ("/api/settings/mcp-connections", CONNECTION),
        "PATCH",
        "/api/settings/mcp-connections/conflict7588",
        {"label": "接続 B"},
        {"timeout_seconds": 20},
    ),
    "tool-policy": (
        None,
        "PATCH",
        "/api/settings/tool-policy",
        {"ask": ["echo"]},
        {"default_mode": "deny"},
    ),
    "sandbox": (
        None,
        "PUT",
        "/api/runtime/sandbox",
        SANDBOX,
        {**SANDBOX, "project_ocid": ""},
    ),
    "automation": (
        ("/api/automations", AUTOMATION),
        "PUT",
        "/api/automations/{id}",
        {**AUTOMATION, "name": "自動実行 B"},
        {**AUTOMATION, "goal": "比べる"},
    ),
    "evaluation-set": (
        ("/api/evaluation-sets", EVALUATION_SET),
        "PUT",
        "/api/evaluation-sets/{id}",
        {**EVALUATION_SET, "name": "評価セット B"},
        {**EVALUATION_SET, "description": "説明"},
    ),
}


@pytest.fixture(params=list(CASES))
def target(request: pytest.FixtureRequest) -> Iterator[tuple[str, str, Any, Any]]:
    created, method, url, first, second = CASES[request.param]
    policy, sandbox = runtime_config_store.get_tool_policy(), runtime_config_store.get_sandbox()
    if created is not None:
        response = client.post(created[0], json=created[1])
        assert response.status_code == 200, response.text
        url = url.format(id=response.json()["data"].get("id"))
    yield method, url, first, second
    if created is not None:
        client.delete(url)
    runtime_config_store.patch_tool_policy(
        default_mode=policy.default_mode,
        allow=sorted(policy.allow),
        ask=sorted(policy.ask),
        deny=sorted(policy.deny),
    )
    runtime_config_store.set_sandbox(sandbox)


def test_second_editor_is_told_instead_of_overwriting(target: tuple[str, str, Any, Any]) -> None:
    method, url, first, second = target
    opened = latest_version(client, url)  # 2 人とも同じ内容を開いた。

    saved = client.request(method, url, json=first, headers=opened)
    assert saved.status_code == 200, saved.text
    after_first = latest_version(client, url)
    assert after_first != opened

    refused = client.request(method, url, json=second, headers=opened)
    assert refused.status_code == 409
    assert refused.json()["error_code"] == "EDIT_CONFLICT"
    assert latest_version(client, url) == after_first

    # 最新の内容を読み込んだ後は保存できる。応答の版で、続けて保存できる。
    again = client.request(method, url, json=second, headers=after_first)
    assert again.status_code == 200, again.text
    assert latest_version(client, url) == {"If-Match": f'"{again.json()["data"]["etag"]}"'}


def test_always_allow_from_an_approval_is_not_lost_by_an_open_editor() -> None:
    """承認の「今後は自動で実行」の後に、前に開いた画面が古い一覧で消さない。"""
    url, policy = "/api/settings/tool-policy", runtime_config_store.get_tool_policy()
    try:
        runtime_config_store.patch_tool_policy(ask=["echo"], allow=[])
        opened = latest_version(client, url)
        runtime_config_store.allow_tool("echo")
        refused = client.patch(url, json={"allow": [], "ask": ["echo"]}, headers=opened)
        assert refused.status_code == 409
        assert "echo" in runtime_config_store.get_tool_policy().allow
    finally:
        runtime_config_store.patch_tool_policy(allow=sorted(policy.allow), ask=sorted(policy.ask))


def test_mcp_connection_returns_the_oauth_fields_except_the_secret() -> None:
    """OAuth の秘密でない欄は応答に入り、保存の後も画面に残る。secret は返さない。"""
    url = "/api/settings/mcp-connections"
    oauth = {
        "auth_mode": "oauth_client_credentials",
        "oauth_token_url": "https://auth.example.test/token",
        "oauth_client_id": "client-a",
        "oauth_scope": "tools",
    }
    created = client.post(
        url, json={**CONNECTION, **oauth, "oauth_client_secret": "synthetic-secret"}
    )
    try:
        assert created.status_code == 200, created.text
        data = created.json()["data"]
        assert {key: data[key] for key in oauth} == oauth
        assert "synthetic-secret" not in created.text
        cleared = client.patch(
            f"{url}/{CONNECTION['server_id']}",
            json={"oauth_scope": ""},
            headers={"If-Match": data["etag"]},
        )
        assert cleared.json()["data"]["oauth_scope"] is None
        masked = client.patch(
            f"{url}/{CONNECTION['server_id']}",
            json={"oauth_token_url": "https://***@auth.example.test/token"},
            headers={"If-Match": cleared.json()["data"]["etag"]},
        )
        assert masked.status_code == 422
    finally:
        client.delete(f"{url}/{CONNECTION['server_id']}")


def test_save_without_the_version_is_refused(target: tuple[str, str, Any, Any]) -> None:
    method, url, first, _second = target
    before = latest_version(client, url)
    assert client.request(method, url, json=first).status_code == 428
    assert latest_version(client, url) == before


def test_save_can_be_retried_after_the_store_failed(
    target: tuple[str, str, Any, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """保存先に書けなかった変更を、自分の競合として断らない。"""
    method, url, first, _second = target
    opened = latest_version(client, url)

    def fail(*_args: object, **_kwargs: object) -> None:
        raise ControlPlaneStoreError("保存できませんでした。")

    with monkeypatch.context() as broken:
        for name in ("save_skill", "save_mcp_connection", "save_tool_policy", "save_sandbox"):
            broken.setattr(control_plane_store, name, fail)
        broken.setattr("app.features.agent.automations._save", fail)
        broken.setattr("app.features.agent.evaluation._save", fail)
        assert client.request(method, url, json=first, headers=opened).status_code == 503
    assert latest_version(client, url) == opened
    assert client.request(method, url, json=first, headers=opened).status_code == 200


def test_run_record_does_not_stop_the_editor() -> None:
    """自動実行の Run の記録では、編集の版が変わらない。"""
    from app.features.agent.automations import automation_store

    created = client.post("/api/automations", json=AUTOMATION).json()["data"]
    try:
        automation_store.change(created["id"], lambda item: setattr(item, "last_run_id", "run-1"))
        detail = client.get(f"/api/automations/{created['id']}").json()["data"]["automation"]
        assert detail["last_run_id"] == "run-1"
        assert detail["etag"] == created["etag"]
    finally:
        client.delete(f"/api/automations/{created['id']}")


def test_mcp_version_does_not_contain_secrets() -> None:
    """API キーだけの変更では版が変わらず、応答にも値が出ない。"""
    url = "/api/settings/mcp-connections/conflict7588"
    client.post("/api/settings/mcp-connections", json={**CONNECTION, "auth_mode": "api_key"})
    try:
        opened = latest_version(client, url)
        saved = client.patch(url, json={"api_key": "synthetic-key"}, headers=opened)
        assert saved.status_code == 200
        assert "synthetic-key" not in saved.text
        assert latest_version(client, url) == opened
    finally:
        client.delete(url)
